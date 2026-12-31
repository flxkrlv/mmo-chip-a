/**
 * useOperatingPointLayout — React binding for the DC operating-point layout
 * resolver. Lifecycle stays in the framework-independent store; this hook
 * only derives UI state and dispatches run requests.
 */

import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  resolveOperatingPointLayout,
  type OperatingPointLayoutContext,
  type OperatingPointLayoutResolution,
} from "./layoutState";
import { runDcOperatingPointForDut } from "./integration";
import {
  isOperatingPointRunActive,
  operatingPointRunKey,
  operatingPointRunsVersion,
  subscribeOperatingPointRuns,
} from "./runs";
import type { DcOperatingPointStore } from "./store";
import type { ElectricalInfluence } from "netlistdraw";

export interface UseOperatingPointLayoutOptions {
  enabled: boolean;
  context: OperatingPointLayoutContext | null | undefined;
  voltageInfluence: ElectricalInfluence;
  store: DcOperatingPointStore;
  timeoutMs?: number;
}

export interface UseOperatingPointLayoutResult {
  resolution: OperatingPointLayoutResolution;
  running: boolean;
  runError: string | null;
  runOp: () => Promise<void>;
  cancelRun: () => void;
}

export function useOperatingPointLayout(
  options: UseOperatingPointLayoutOptions,
): UseOperatingPointLayoutResult {
  const { enabled, context, voltageInfluence, store, timeoutMs } = options;
  const [localRunning, setLocalRunning] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const subscribeStore = useCallback(
    (listener: () => void) => store.subscribe(listener),
    [store],
  );
  const getStoreVersion = useCallback(() => store.getVersion(), [store]);
  const storeVersion = useSyncExternalStore(subscribeStore, getStoreVersion, () => 0);

  const runsVersion = useSyncExternalStore(
    subscribeOperatingPointRuns,
    operatingPointRunsVersion,
    () => 0,
  );

  const projectId = context?.projectId ?? context?.dieId ?? "";
  const runKey = context
    ? operatingPointRunKey({
      projectId,
      dieId: context.dieId,
      scope: context.scope,
    })
    : "";

  const resolution = useMemo(
    () => resolveOperatingPointLayout({
      enabled,
      context,
      voltageInfluence,
      store,
      localRunning,
      running: runKey ? isOperatingPointRunActive(runKey) : false,
    }),
    [enabled, context, voltageInfluence, store, storeVersion, runsVersion, localRunning, runKey],
  );

  const runOp = useCallback(async () => {
    if (!context || !resolution.config) return;
    if (localRunning || isOperatingPointRunActive(runKey)) return;
    setRunError(null);
    const controller = new AbortController();
    abortRef.current = controller;
    setLocalRunning(true);
    try {
      const mapping = resolution.mapping;
      if (!mapping) return;
      await runDcOperatingPointForDut({
        projectId: projectId || context.dieId,
        dieId: context.dieId,
        backend: context.backend,
        binPath: context.binPath,
        scope: context.scope,
        dutNetlist: context.dutNetlist,
        dutName: context.dutName,
        dutLabel: context.dutLabel,
        primitiveBindings: resolution.primitiveBindings,
        config: resolution.config,
        composedNetlist: resolution.config.mode === "customTestbench"
          ? context.customTestbenchNetlist
          : undefined,
        selection: context.selection,
        customModels: context.customModels,
        mapping: {
          namedNets: mapping.namedNets,
          exportedNames: mapping.exportedNames,
          globals: mapping.globals,
        },
        terminals: mapping.terminals,
        timeoutMs,
        signal: controller.signal,
        store,
      });
    } catch (error) {
      if (!controller.signal.aborted) {
        setRunError(error instanceof Error ? error.message : String(error));
      }
    } finally {
      setLocalRunning(false);
      abortRef.current = null;
    }
  }, [
    context, resolution.config, resolution.mapping, resolution.primitiveBindings,
    localRunning, runKey, projectId, store, timeoutMs,
  ]);

  const cancelRun = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  return {
    resolution,
    running: resolution.running,
    runError,
    runOp,
    cancelRun,
  };
}
