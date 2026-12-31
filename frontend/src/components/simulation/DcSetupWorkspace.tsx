/**
 * DcSetupWorkspace — optional DC operating point setup in Spice Sim.
 *
 * Owns the per-die/scope DC Setup config (persisted in the framework-
 * independent operating-point store) and previews/runs the derived `.op`
 * deck. It never edits the extracted netlist or the custom testbench text;
 * switching between "DC Setup" and "Custom testbench" keeps both intact.
 */

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { AnalogDevice } from "shared";
import type { SpiceModelSelection } from "shared/spiceModels";
import { useI18n } from "../../i18n/useI18n";
import {
  applyTerminalSuggestion,
  buildDerivedOpDeck,
  buildDutMappingContext,
  computeOperatingPointFingerprints,
  createDcSetupConfig,
  findTerminalExcitation,
  operatingPointStore,
  runDcSetupOperatingPoint,
  setCustomReferenceTerminal,
  setSimulationTemperature,
  setTerminalKind,
  setTerminalReferenceNode,
  setTerminalValue,
  switchDcSetupMode,
  suggestTerminalExcitation,
  type DcOperatingPointStore,
  type DcSetupConfig,
  type DcSetupMode,
  type OperatingPointBackend,
  type OperatingPointScope,
  type TerminalExcitationKind,
} from "../../lib/simulation/operatingPoint";
import type { DiagnosticMessage } from "../../lib/simulation/operatingPoint";

type Translate = (key: string, params?: Record<string, string | number>) => string;

export interface DcSetupWorkspaceProps {
  projectId?: string;
  dieId: string;
  scope: OperatingPointScope;
  dutLabel: string;
  dutName: string;
  dutNetlist: string;
  /** Current composed/edited simulation netlist (used in Custom testbench mode only). */
  customNetlist: string;
  selection: SpiceModelSelection;
  customModels: string;
  namedNets: Map<number, string>;
  /** Explicit deck net aliases (net id → exported alias). */
  netAliases?: Map<number, string>;
  selectedDeviceNames?: string[];
  /** Extracted analog devices used to bind deck primitives for region points. */
  devices?: AnalogDevice[];
  backend: OperatingPointBackend;
  onBackendChange: (backend: OperatingPointBackend) => void;
  binPath?: string;
  onEditModels: () => void;
  /** Existing testbench editor; rendered inside the Custom testbench tab. */
  customEditor?: ReactNode;
  /** Optional return action (e.g. back to the schematic). */
  returnAction?: ReactNode;
  /** Injectable store for tests; defaults to the shared singleton. */
  store?: DcOperatingPointStore;
  timeoutMs?: number;
  /** Open this mode once when arriving from "Configure in Spice Sim". */
  focusMode?: DcSetupMode;
  /** Demo handoff: run the operating point once when a non-zero nonce mounts. */
  autoRunNonce?: number;
}

const LABEL_STYLE = {
  fontSize: 9,
  fontWeight: 600,
  color: "var(--ink3)",
  textTransform: "uppercase" as const,
  letterSpacing: 0.4,
};

const SELECT_STYLE = {
  width: "100%",
  fontSize: 10,
  padding: "3px 4px",
  borderRadius: 3,
  background: "var(--bg)",
  color: "var(--ink2)",
  border: "1px solid var(--l2)",
  fontFamily: "var(--mono, monospace)",
};

const INPUT_STYLE = {
  width: "100%",
  boxSizing: "border-box" as const,
  fontSize: 10,
  padding: "3px 4px",
  borderRadius: 3,
  background: "var(--bg)",
  color: "var(--ink)",
  border: "1px solid var(--l2)",
  fontFamily: "var(--mono, monospace)",
};

const KIND_LABELS: Record<TerminalExcitationKind | "unconfigured", string> = {
  unconfigured: "operatingPoint:dcSetup.unconfigured",
  reference: "operatingPoint:dcSetup.kindReference",
  dc_voltage: "operatingPoint:dcSetup.kindDcVoltage",
  dc_current: "operatingPoint:dcSetup.kindDcCurrent",
  high_z: "operatingPoint:dcSetup.kindHighZ",
  external: "operatingPoint:dcSetup.kindExternal",
};

function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return String(value);
  if (value === 0) return "0";
  const magnitude = Math.abs(value);
  if (magnitude >= 1e-3 && magnitude < 1e5) return Number(value.toPrecision(5)).toString();
  return value.toExponential(3);
}

function modelStatusOf(deck: ReturnType<typeof buildDerivedOpDeck>): {
  configured: boolean;
  models: number;
  missing: string[];
  genericNames: string[];
} {
  const mv = deck.diagnostics.modelValidation;
  return {
    configured: mv.missingModels.length === 0 && mv.models.length > 0,
    models: mv.models.length,
    missing: mv.missingModels,
    genericNames: mv.models.filter((m) => m.generic).map((m) => m.name),
  };
}

function dedupeDiagnostics(messages: DiagnosticMessage[]): DiagnosticMessage[] {
  const seen = new Set<string>();
  const out: DiagnosticMessage[] = [];
  for (const m of messages) {
    const key = `${m.severity}|${m.code}|${m.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(m);
  }
  return out;
}

function severityColor(severity: DiagnosticMessage["severity"]): string {
  if (severity === "error") return "var(--bad)";
  if (severity === "warning") return "var(--warn, #d19a3a)";
  return "var(--ink3)";
}

function TerminalRow({
  terminal,
  config,
  onConfig,
  t,
  disabled,
}: {
  terminal: string;
  config: DcSetupConfig;
  onConfig: (next: DcSetupConfig) => void;
  t: Translate;
  disabled?: boolean;
}) {
  const excitation = findTerminalExcitation(config, terminal);
  const kind: TerminalExcitationKind | "" = excitation?.kind ?? "";
  const suggestion = suggestTerminalExcitation(terminal);
  const [valueDraft, setValueDraft] = useState(
    excitation?.value !== undefined ? String(excitation.value) : "",
  );
  const [secondDraft, setSecondDraft] = useState(excitation?.referenceNode ?? "");
  const hasValue = kind === "dc_voltage" || kind === "dc_current";
  const unit = kind === "dc_current" ? "A" : "V";

  const showSuggestion = suggestion.kind !== kind &&
    (suggestion.kind !== "high_z" || kind === "");

  return (
    <div style={{ display: "grid", gap: 3, padding: "4px 0", borderBottom: "1px solid var(--l1)" }}>
      <div style={{ display: "grid", gridTemplateColumns: "58px minmax(0,1fr) 58px 46px", gap: 4, alignItems: "center" }}>
        <span style={{ fontSize: 10, fontFamily: "var(--mono, monospace)", color: "var(--ink)", overflow: "hidden", textOverflow: "ellipsis" }} title={terminal}>
          {terminal}
        </span>
        <select
          aria-label={`${t("operatingPoint:dcSetup.excitation")} ${terminal}`}
          value={kind}
          disabled={disabled}
          onChange={(e) => onConfig(setTerminalKind(config, terminal, e.target.value as TerminalExcitationKind))}
          style={SELECT_STYLE}
        >
          <option value="">{t(KIND_LABELS.unconfigured)}</option>
          {(["reference", "dc_voltage", "dc_current", "high_z", "external"] as TerminalExcitationKind[]).map((k) => (
            <option key={k} value={k}>{t(KIND_LABELS[k])}</option>
          ))}
        </select>
        <div style={{ display: "flex", alignItems: "center", gap: 2 }}>
          <input
            aria-label={`${t("operatingPoint:dcSetup.value")} ${terminal}`}
            type="text"
            inputMode="decimal"
            value={hasValue ? valueDraft : ""}
            placeholder={hasValue ? (kind === "dc_current" ? "A" : "V") : "—"}
            disabled={disabled || !hasValue}
            onChange={(e) => {
              const text = e.target.value;
              setValueDraft(text);
              const trimmed = text.trim();
              if (trimmed === "") {
                onConfig(setTerminalValue(config, terminal, undefined));
              } else {
                const parsed = Number(trimmed);
                if (Number.isFinite(parsed)) onConfig(setTerminalValue(config, terminal, parsed));
              }
            }}
            style={{ ...INPUT_STYLE, opacity: hasValue ? 1 : 0.45, textAlign: "right" }}
          />
          {hasValue && <span style={{ fontSize: 9, color: "var(--ink3)", width: 10 }}>{unit}</span>}
        </div>
        <input
          aria-label={`${t("operatingPoint:dcSetup.secondNode")} ${terminal}`}
          type="text"
          value={hasValue ? secondDraft : ""}
          placeholder="0"
          title={t("operatingPoint:dcSetup.secondNodePlaceholder")}
          disabled={disabled || !hasValue}
          onChange={(e) => {
            const text = e.target.value;
            setSecondDraft(text);
            onConfig(setTerminalReferenceNode(config, terminal, text));
          }}
          style={{ ...INPUT_STYLE, opacity: hasValue ? 1 : 0.45 }}
        />
      </div>
      {showSuggestion && (
        <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 9, color: "var(--ink3)", paddingLeft: 62 }}>
          <span>
            {t("operatingPoint:dcSetup.suggested")}: {suggestion.label}
          </span>
          <button
            className="btn ghost"
            style={{ fontSize: 9, padding: "0 5px" }}
            disabled={disabled}
            title={suggestion.reason}
            onClick={() => onConfig(applyTerminalSuggestion(config, terminal, suggestion.kind))}
          >
            {t("operatingPoint:dcSetup.applySuggestion")}
          </button>
        </div>
      )}
    </div>
  );
}

export function DcSetupWorkspace({
  projectId,
  dieId,
  scope,
  dutLabel,
  dutName,
  dutNetlist,
  customNetlist,
  selection,
  customModels,
  namedNets,
  netAliases,
  selectedDeviceNames,
  devices,
  backend,
  onBackendChange,
  binPath,
  onEditModels,
  customEditor,
  returnAction,
  store = operatingPointStore,
  timeoutMs,
  focusMode,
  autoRunNonce,
}: DcSetupWorkspaceProps) {
  const { t: rawT } = useI18n();
  const t: Translate = useCallback((key, params) => rawT(key, params), [rawT]);
  const effectiveProjectId = projectId ?? dieId;

  const storeKey = useMemo(
    () => ({ projectId: effectiveProjectId, dieId, scope }),
    [effectiveProjectId, dieId, scope],
  );

  const [config, setConfig] = useState<DcSetupConfig>(() => {
    const saved = store.getDcSetupConfigForScope(effectiveProjectId, dieId, scope);
    if (saved && focusMode && saved.mode !== focusMode) {
      return switchDcSetupMode(saved, focusMode);
    }
    return saved ?? createDcSetupConfig(focusMode ?? "dcSetup");
  });
  const commitConfig = useCallback(
    (next: DcSetupConfig) => {
      setConfig(next);
      store.setDcSetupConfig(storeKey, next);
    },
    [store, storeKey],
  );
  const appliedFocusMode = useRef<DcSetupMode | undefined>(undefined);
  useEffect(() => {
    if (!focusMode || appliedFocusMode.current === focusMode) return;
    appliedFocusMode.current = focusMode;
    if (config.mode !== focusMode) {
      commitConfig(switchDcSetupMode(config, focusMode));
    }
  }, [focusMode, config, commitConfig]);

  const subscribe = useCallback((listener: () => void) => store.subscribe(listener), [store]);
  const getVersion = useCallback(() => store.getVersion(), [store]);
  const getServerVersion = useCallback(() => 0, []);
  useSyncExternalStore(subscribe, getVersion, getServerVersion);

  const mapping = useMemo(
    () => buildDutMappingContext({
      scope,
      dutNetlist,
      namedNets,
      netAliases,
      selectedDeviceNames,
      config,
    }),
    [scope, dutNetlist, namedNets, netAliases, selectedDeviceNames, config],
  );

  const deckResult = useMemo(
    () => buildDerivedOpDeck({
      scope,
      dutNetlist,
      dutName,
      dutLabel,
      terminals: mapping.terminals,
      config,
      composedNetlist: config.mode === "customTestbench" ? customNetlist : undefined,
      selection,
      customModels,
    }),
    [scope, dutNetlist, dutName, dutLabel, mapping.terminals, config, customNetlist, selection, customModels],
  );

  const currentFingerprints = useMemo(
    () => computeOperatingPointFingerprints({
      scope,
      dutNetlist,
      config,
      selection,
      customModels,
      customTestbenchText: config.mode === "customTestbench" ? customNetlist : "",
      mapping: {
        exportedNames: mapping.exportedNames,
        instancePath: scope.instancePath,
      },
    }),
    [scope, dutNetlist, config, selection, customModels, customNetlist, mapping.exportedNames],
  );

  const lookup = store.getSnapshotForCurrent(storeKey, currentFingerprints);
  const snapshot = lookup.snapshot;

  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const [showDeck, setShowDeck] = useState(false);
  const [showNodeVoltages, setShowNodeVoltages] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const runOp = useCallback(async () => {
    if (running) return;
    setRunError(null);
    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);
    try {
      await runDcSetupOperatingPoint({
        projectId: effectiveProjectId,
        dieId,
        backend,
        binPath,
        scope,
        dutNetlist,
        dutName,
        dutLabel,
        config,
        deck: deckResult.deck,
        devices,
        selectedDeviceNames,
        composedNetlist: config.mode === "customTestbench" ? customNetlist : undefined,
        selection,
        customModels,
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
    } catch (err) {
      if (!controller.signal.aborted) {
        setRunError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setRunning(false);
      abortRef.current = null;
    }
  }, [
    running, effectiveProjectId, dieId, backend, binPath, scope, dutNetlist, dutName,
    dutLabel, config, deckResult.deck, devices, selectedDeviceNames, customNetlist,
    selection, customModels, mapping, timeoutMs, store,
  ]);

  const cancelRun = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const lastAutoRunNonce = useRef(0);
  useEffect(() => {
    if (!autoRunNonce || lastAutoRunNonce.current === autoRunNonce) return;
    lastAutoRunNonce.current = autoRunNonce;
    void runOp();
  }, [autoRunNonce, runOp]);

  const modelStatus = modelStatusOf(deckResult);
  const deckMessages = dedupeDiagnostics([
    ...deckResult.messages,
    ...deckResult.errors,
    ...deckResult.warnings,
    ...(deckResult.diagnostics.controlBlocks.warnings ?? []).map((w) => ({
      code: "control_warning", severity: "warning" as const, message: w,
    })),
    ...(snapshot?.diagnostics.messages ?? []),
  ]);
  const statusKey = running
    ? "running"
    : snapshot
      ? snapshot.status
      : config.mode === "dcSetup" && !deckResult.valid
        ? "notConfigured"
        : "readyToRun";
  const statusColor =
    statusKey === "valid" ? "var(--ok)"
    : statusKey === "partial" ? "var(--warn, #d19a3a)"
    : statusKey === "failed" ? "var(--bad)"
    : statusKey === "stale" ? "var(--warn, #d19a3a)"
    : "var(--ink3)";
  const nodeMapping = snapshot?.diagnostics.nodeMapping;
  const nodeVoltages = snapshot?.nodeVoltages ?? {};
  const isCustom = config.mode === "customTestbench";

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 10, color: "var(--ink2)" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <span style={{ fontSize: 10, fontWeight: 600, color: "var(--ink3)", textTransform: "uppercase", letterSpacing: 0.5 }}>
          {t("operatingPoint:dcSetup.title")}
        </span>
        <div style={{ flex: 1 }} />
        {returnAction}
      </div>

      <div style={{ display: "flex", gap: 2, background: "var(--l1)", borderRadius: 4, padding: 2 }}>
        {(["dcSetup", "customTestbench"] as const).map((mode) => (
          <button
            key={mode}
            className={`btn ghost${config.mode === mode ? " on" : ""}`}
            style={{ flex: 1, fontSize: 10, padding: "3px 4px" }}
            disabled={running}
            onClick={() => commitConfig(switchDcSetupMode(config, mode))}
          >
            {mode === "dcSetup" ? t("operatingPoint:dcSetup.modeDcSetup") : t("operatingPoint:dcSetup.modeCustom")}
          </button>
        ))}
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "64px minmax(0,1fr)", gap: "4px 6px", alignItems: "center" }}>
        <span style={LABEL_STYLE}>{t("operatingPoint:dcSetup.dut")}</span>
        <span style={{ fontSize: 10, color: "var(--ink)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={dutLabel}>
          {dutLabel}
        </span>
        <span style={LABEL_STYLE}>{t("operatingPoint:dcSetup.models")}</span>
        <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
          <span style={{ fontSize: 10, color: modelStatus.configured ? "var(--ok)" : "var(--bad)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {modelStatus.configured
              ? t("operatingPoint:dcSetup.modelsReady")
              : t("operatingPoint:dcSetup.modelsMissing")}
          </span>
          <button className="btn ghost" style={{ fontSize: 9, padding: "0 4px" }} onClick={onEditModels}>
            {t("operatingPoint:dcSetup.editModels")}
          </button>
        </div>
        <span style={LABEL_STYLE}>{t("operatingPoint:dcSetup.backend")}</span>
        <select
          value={backend}
          disabled={running}
          onChange={(e) => onBackendChange(e.target.value as OperatingPointBackend)}
          style={SELECT_STYLE}
        >
          <option value="wasm">{t("operatingPoint:dcSetup.backendWasm")}</option>
          <option value="server">{t("operatingPoint:dcSetup.backendServer")}</option>
        </select>
      </div>

      <div style={{ fontSize: 9, color: "var(--ink3)" }}>
        {t("operatingPoint:dcSetup.modelCount", { count: modelStatus.models })}
      </div>

      {modelStatus.missing.length > 0 && (
        <div style={{ padding: "5px 7px", borderRadius: 4, border: "1px solid var(--bad)", background: "rgba(239,68,68,0.08)", color: "var(--bad)", fontSize: 9, lineHeight: 1.45 }}>
          {t("operatingPoint:dcSetup.modelsMissing")}: <span style={{ fontFamily: "var(--mono, monospace)" }}>{modelStatus.missing.join(", ")}</span>
        </div>
      )}
      {modelStatus.genericNames.length > 0 && (
        <div style={{ padding: "5px 7px", borderRadius: 4, border: "1px solid var(--warn, #d19a3a)", background: "rgba(209,154,58,0.08)", color: "var(--warn, #d19a3a)", fontSize: 9, lineHeight: 1.45 }}>
          {t("operatingPoint:dcSetup.modelsGenericWarning")}
          <div style={{ marginTop: 2, fontFamily: "var(--mono, monospace)" }}>
            {modelStatus.genericNames.join(", ")} ({t("operatingPoint:dcSetup.genericBadge")})
          </div>
        </div>
      )}

      {!isCustom ? (
        <>
          <div style={{ display: "grid", gridTemplateColumns: "58px minmax(0,1fr) 58px 46px", gap: 4, ...LABEL_STYLE, paddingTop: 2 }}>
            <span>{t("operatingPoint:dcSetup.terminal")}</span>
            <span>{t("operatingPoint:dcSetup.excitation")}</span>
            <span>{t("operatingPoint:dcSetup.value")}</span>
            <span title={t("operatingPoint:dcSetup.secondNode")}>{t("operatingPoint:dcSetup.secondNode")}</span>
          </div>
          {mapping.terminals.length === 0 ? (
            <div style={{ fontSize: 10, color: "var(--ink3)" }}>{t("operatingPoint:dcSetup.noTerminals")}</div>
          ) : (
            <div>
              {mapping.terminals.map((terminal) => {
                const kind = findTerminalExcitation(config, terminal)?.kind ?? "";
                return (
                  <TerminalRow
                    key={`${terminal}:${kind}`}
                    terminal={terminal}
                    config={config}
                    onConfig={commitConfig}
                    t={t}
                    disabled={running}
                  />
                );
              })}
            </div>
          )}
          <div style={{ fontSize: 9, color: "var(--ink3)", lineHeight: 1.45 }}>
            {t("operatingPoint:dcSetup.suggestionHint")} {t("operatingPoint:dcSetup.referenceHint")}
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <span style={{ ...LABEL_STYLE, whiteSpace: "nowrap" }}>{t("operatingPoint:dcSetup.temperature")}</span>
            <input
              type="text"
              inputMode="decimal"
              aria-label={t("operatingPoint:dcSetup.temperature")}
              value={config.temperature !== undefined ? String(config.temperature) : ""}
              disabled={running}
              placeholder="27"
              onChange={(e) => {
                const trimmed = e.target.value.trim();
                if (trimmed === "") commitConfig(setSimulationTemperature(config, undefined));
                else if (trimmed === "-" || trimmed.endsWith(".")) return;
                else {
                  const n = Number(trimmed);
                  if (Number.isFinite(n)) commitConfig(setSimulationTemperature(config, n));
                }
              }}
              style={{ ...INPUT_STYLE, width: 64 }}
            />
          </div>

          <div>
            <div style={{ ...LABEL_STYLE, marginBottom: 3 }}>{t("operatingPoint:dcSetup.generatedSources")}</div>
            <pre style={{ margin: 0, padding: "5px 7px", background: "var(--bg)", border: "1px solid var(--l2)", borderRadius: 4, fontSize: 9, fontFamily: "var(--mono, monospace)", color: "var(--ink2)", whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: 110, overflow: "auto" }}>
              {deckResult.generatedSources.length > 0
                ? deckResult.generatedSources.join("\n")
                : t("operatingPoint:dcSetup.noSources")}
            </pre>
            <div style={{ fontSize: 9, color: "var(--ink3)", marginTop: 2 }}>{t("operatingPoint:dcSetup.sourcesNote")}</div>
          </div>
        </>
      ) : (
        <>
          <div style={{ fontSize: 9, color: "var(--ink3)", lineHeight: 1.45 }}>
            {t("operatingPoint:dcSetup.customTestbenchNote")}
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr", gap: 3 }}>
            <span style={LABEL_STYLE}>{t("operatingPoint:dcSetup.customReference")}</span>
            <select
              value={config.customReferenceTerminal ?? ""}
              disabled={running}
              onChange={(e) => commitConfig(setCustomReferenceTerminal(config, e.target.value || undefined))}
              style={SELECT_STYLE}
            >
              <option value="">{t("operatingPoint:dcSetup.customReferenceNone")}</option>
              {mapping.terminals.map((terminal) => (
                <option key={terminal} value={terminal}>{terminal}</option>
              ))}
            </select>
            <span style={{ fontSize: 9, color: "var(--ink3)" }}>{t("operatingPoint:dcSetup.customRefHint")}</span>
          </div>
          {customEditor}
          <div style={{ fontSize: 9, color: "var(--ink3)" }}>{t("operatingPoint:dcSetup.dcSetupPreserved")}</div>
        </>
      )}

      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <button className="btn" style={{ fontSize: 10 }} disabled={running} onClick={() => void runOp()}>
          {running ? t("operatingPoint:dcSetup.runningOp") : t("operatingPoint:dcSetup.runOp")}
        </button>
        {running && (
          <button className="btn ghost" style={{ fontSize: 10 }} onClick={cancelRun}>
            {t("operatingPoint:dcSetup.cancelOp")}
          </button>
        )}
        <div style={{ flex: 1 }} />
        <button className="btn ghost" style={{ fontSize: 10 }} onClick={() => setShowDeck((v) => !v)}>
          {showDeck ? t("operatingPoint:dcSetup.hideDeck") : t("operatingPoint:dcSetup.showDeck")}
        </button>
      </div>

      {runError && (
        <div style={{ fontSize: 9, color: "var(--bad)" }}>
          {t("operatingPoint:dcSetup.runFailed")}: {runError}
        </div>
      )}

      <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 9 }}>
        <span style={{ color: statusColor, fontWeight: 600 }}>{t(`operatingPoint:status.${statusKey}`)}</span>
        {!deckResult.valid && !snapshot && (
          <span style={{ color: "var(--bad)" }}>{t("operatingPoint:dcSetup.deckInvalid")}</span>
        )}
        {nodeMapping && (
          <span style={{ color: "var(--ink3)" }}>
            {t("operatingPoint:dcSetup.mappedNets")}: {t("operatingPoint:dcSetup.mappedOf", { mapped: nodeMapping.mappedCount, total: nodeMapping.totalCount })}
          </span>
        )}
        {snapshot?.diagnostics.durationMs !== undefined && (
          <span style={{ color: "var(--ink3)" }}>{Math.round(snapshot.diagnostics.durationMs)} ms</span>
        )}
      </div>
      {snapshot && (
        <div style={{ fontSize: 9, color: "var(--ink3)" }}>
          {t("operatingPoint:dcSetup.snapshotTime", { time: snapshot.createdAt })}
          {snapshot.backend ? ` · ${snapshot.backend}` : ""}
        </div>
      )}

      {showDeck && (
        <div>
          <div style={{ ...LABEL_STYLE, marginBottom: 3 }}>{t("operatingPoint:dcSetup.deckPreview")}</div>
          <pre style={{ margin: 0, padding: "6px 7px", background: "var(--bg)", border: "1px solid var(--l2)", borderRadius: 4, fontSize: 9, fontFamily: "var(--mono, monospace)", color: "var(--ink2)", whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: 220, overflow: "auto" }}>
            {deckResult.deck}
          </pre>
        </div>
      )}

      {deckMessages.length > 0 && (
        <div>
          <div style={{ ...LABEL_STYLE, marginBottom: 3 }}>{t("operatingPoint:dcSetup.diagnostics")}</div>
          <div style={{ display: "grid", gap: 2, maxHeight: 150, overflow: "auto" }}>
            {deckMessages.slice(0, 60).map((m, i) => (
              <div key={`${m.code}:${i}`} style={{ fontSize: 9, lineHeight: 1.4, color: severityColor(m.severity) }}>
                {m.message}
                {m.heuristic ? " (heuristic)" : ""}
              </div>
            ))}
          </div>
        </div>
      )}

      {snapshot && Object.keys(nodeVoltages).length > 0 && (
        <div>
          <button className="btn ghost" style={{ fontSize: 9, padding: "0 4px" }} onClick={() => setShowNodeVoltages((v) => !v)}>
            {t("operatingPoint:dcSetup.nodeVoltages", { count: Object.keys(nodeVoltages).length })}
          </button>
          {showNodeVoltages && (
            <div style={{ maxHeight: 140, overflow: "auto", marginTop: 3, display: "grid", gridTemplateColumns: "minmax(0,1fr) auto", gap: "1px 10px", fontSize: 9, fontFamily: "var(--mono, monospace)" }}>
              {Object.entries(nodeVoltages).sort((a, b) => a[0].localeCompare(b[0], "en")).map(([name, value]) => (
                <div key={name} style={{ display: "contents" }}>
                  <span style={{ color: "var(--ink2)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={name}>{name}</span>
                  <span style={{ color: "var(--ink)" }}>{formatNumber(value)} V</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
