import { useEffect, useRef, useState } from "react";
import type { AnalogDevice, DieAnnotations } from "shared";
import { collectDieWideChunked } from "../api/dieWideAnalog";
import { applyAnalogOverrides } from "../api/analogNetlist";
import { CellTypeDeviceCache } from "../lib/extraction/deviceCache";
import { loadClipper } from "../lib/extraction/clipper";
import { useExtractionProgress } from "../state/extractionProgress";
import { useRegistryVersion } from "../state/deviceRegistry";
import { useAnalogNamesVersion } from "../state/analogDeviceNames";
import { useSession, DEFAULT_METAL_STACK } from "../state/session";
import type { ErcReportedFinding } from "../lib/erc/types";

interface DieExtractionResult {
  devices: AnalogDevice[];
  netNames: Map<number, string>;
  unconnectedCount: number;
  warnings: string[];
  ercFindings: ErcReportedFinding[];
  netIdMap: Map<string, number>;
}

const emptyResult: DieExtractionResult = {
  devices: [],
  netNames: new Map(),
  unconnectedCount: 0,
  warnings: [],
  ercFindings: [],
  netIdMap: new Map(),
};

export function useDieExtraction(
  annotations: DieAnnotations | undefined,
): DieExtractionResult {
  const cacheRef = useRef<CellTypeDeviceCache | null>(null);
  if (cacheRef.current === null) {
    cacheRef.current = new CellTypeDeviceCache();
  }

  const regVer = useRegistryVersion((s) => s.v);
  const namesVer = useAnalogNamesVersion((s) => s.v);
  const { setProgress, setLastExtraction, reset } = useExtractionProgress();
  const [result, setResult] = useState<DieExtractionResult>(emptyResult);
  const runIdRef = useRef(0);

  useEffect(() => {
    if (!annotations) {
      setResult(emptyResult);
      reset();
      return;
    }

    const thisRun = ++runIdRef.current;
    const ctrl = new AbortController();
    const umPerPx = annotations.umPerPx ?? 1;
    const ctCount = annotations.cellTypes?.length ?? 0;
    const startTime = performance.now();

    const metalStack = useSession.getState().metalStack ?? DEFAULT_METAL_STACK;
    // Don't report or cache a transient fallback while the geometry engine
    // is still loading. A real load failure still uses the existing fallback.
    loadClipper().catch(() => null).then(() =>
      ctrl.signal.aborted ? null : collectDieWideChunked(
        annotations,
        umPerPx,
        undefined,
        cacheRef.current!,
        { signal: ctrl.signal, chunkSize: 10 },
        metalStack.metals[0]?.layer,
      )
    )
      .then((r) => {
        if (!r || ctrl.signal.aborted || thisRun !== runIdRef.current) return;
        const elapsed = performance.now() - startTime;
        applyAnalogOverrides(r.devices);
        const unconnectedCount = r.devices.reduce(
          (sum, d) => sum + d.terminals.filter((t) => t.netId >= 2000).length,
          0,
        );
        setResult({
          devices: r.devices,
          netNames: r.namedNets,
          unconnectedCount,
          warnings: r.warnings,
          ercFindings: r.ercFindings,
          netIdMap: r.netIdMap,
        });
        setLastExtraction(Math.round(elapsed), ctCount, elapsed < 5);
      })
      .catch((e: any) => {
        if (thisRun !== runIdRef.current) return;
        reset();
        if (e.name !== "AbortError" && e.name !== "DOMException") throw e;
      });

    return () => {
      ctrl.abort();
    };
  }, [annotations, regVer, namesVer, setProgress, setLastExtraction, reset]);

  return result;
}
