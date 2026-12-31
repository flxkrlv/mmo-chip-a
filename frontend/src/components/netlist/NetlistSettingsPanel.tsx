/**
 * NetlistSettingsPanel.tsx — Settings modal for the Netlist schematic tabs
 * (Static + Interactive engines). Mirrors the die viewer SettingsPanel
 * (modal + ESC-to-close) but scoped to schematic renderer controls:
 *
 *   - shared layout (strategy / direction / compaction)
 *   - vertical placement row budget (independent of operating point)
 *   - optional DC operating-point placement + voltage overlay
 *   - fine spacing / behavior toggles (edge gaps, merge, straight edges)
 *
 * The Interactive engine forwards these into `AnalogLayoutOptions`;
 * the Static engine uses them via the existing netlist2svg skin selectors.
 */

import { useEffect, useId, useRef, useState } from "react";
import type { ElectricalInfluence } from "netlistdraw";
import type { LayoutShapePreference } from "../../lib/schematic/layoutShape";
import {
  LAYOUT_STRATEGIES,
  LAYOUT_DIRECTIONS,
  COMPACTION_LEVELS,
  type LayoutStrategy,
  type LayoutDirection,
  type CompactionLevel,
} from "../../lib/schematic/netlist2svgSkin";
import { useI18n } from "../../i18n/useI18n";
import {
  parsePositiveInteger,
  summarizeDcExcitation,
} from "../../lib/simulation/operatingPoint/dcSetupState";
import type {
  OperatingPointLayoutResolution,
  OperatingPointLayoutStatus,
} from "../../lib/simulation/operatingPoint/layoutState";

type LayoutEngineOption = "auto" | "semantic" | "elk";
type RailsOption = "auto" | "continuous" | "distributed";

const LAYOUT_ENGINES: Array<{ value: LayoutEngineOption; label: string; desc: string }> = [
  { value: "auto", label: "Auto (semantic)", desc: "Recognize mirrors, pairs, cascades and active loads; fall back to ELK" },
  { value: "semantic", label: "Semantic first", desc: "Try semantic recognition first; fall back to ELK when it does not apply" },
  { value: "elk", label: "ELK only", desc: "Classic layered placement without semantic recognition" },
];

const ANALOG_RAILS: Array<{ value: RailsOption; label: string; desc: string }> = [
  { value: "auto", label: "Auto", desc: "Auto (Analog): prefer one continuous rail per recognized domain, even on large circuits" },
  { value: "continuous", label: "Continuous (Global)", desc: "One reserved trunk channel per supply rail above/below the device shell" },
  { value: "distributed", label: "Distributed", desc: "Local supply symbols grouped near the devices they feed" },
];

const PRESET_ROWS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] as const;

export interface OperatingPointPanelProps {
  enabled: boolean;
  setEnabled: (v: boolean) => void;
  voltageInfluence: ElectricalInfluence;
  setVoltageInfluence: (v: ElectricalInfluence) => void;
  showNodeVoltages: boolean;
  setShowNodeVoltages: (v: boolean) => void;
  /** Independent operating-region overlays (default off; do not affect placement/DC voltages). */
  showOperatingRegions: boolean;
  setShowOperatingRegions: (v: boolean) => void;
  colorByOperatingRegion: boolean;
  setColorByOperatingRegion: (v: boolean) => void;
  resolution: OperatingPointLayoutResolution;
  scopeLabel: string;
  runError?: string | null;
  onRunOp: () => void;
  onCancelRun: () => void;
  onConfigure: () => void;
}

type Props = {
  compact?: boolean;
  open: boolean;
  onClose: () => void;
  // Shared layout
  layoutStrategy: LayoutStrategy;
  setLayoutStrategy: (v: LayoutStrategy) => void;
  layoutDirection: LayoutDirection;
  setLayoutDirection: (v: LayoutDirection) => void;
  compactionLevel: CompactionLevel;
  setCompactionLevel: (v: CompactionLevel) => void;
  layoutEngine: LayoutEngineOption;
  setLayoutEngine: (v: LayoutEngineOption) => void;
  layoutShape: LayoutShapePreference;
  setLayoutShape: (v: LayoutShapePreference) => void;
  /** Independent-group separation (v4 experiment); applies on next explicit Arrange. */
  separateIndependentGroups?: boolean;
  setSeparateIndependentGroups?: (v: boolean) => void;
  /** Experimental Analog v4 candidate; applies on next explicit Arrange. */
  experimentalV4?: boolean;
  setExperimentalV4?: (v: boolean) => void;
  /** True while changed grouping/v4 flags await the next explicit Arrange. */
  groupingPending?: boolean;
  rails: RailsOption;
  setRails: (v: RailsOption) => void;
  // Vertical placement row budget (independent of OP)
  maxDeviceRows: number | null;
  setMaxDeviceRows: (v: number | null) => void;
  rowLimitMode: "soft" | "strict";
  setRowLimitMode: (v: "soft" | "strict") => void;
  // DC operating point
  operatingPoint: OperatingPointPanelProps;
  // Fine spacing / behavior (interactive engine)
  nodeNode: number | undefined;
  setNodeNode: (v: number | undefined) => void;
  betweenLayers: number | undefined;
  setBetweenLayers: (v: number | undefined) => void;
  edgeEdge: number | undefined;
  setEdgeEdge: (v: number | undefined) => void;
  edgeNode: number | undefined;
  setEdgeNode: (v: number | undefined) => void;
  favorStraightEdges: boolean;
  setFavorStraightEdges: (v: boolean) => void;
  showIoPins: boolean;
  setShowIoPins: (v: boolean) => void;
  showMosBulk: boolean;
  setShowMosBulk: (v: boolean) => void;
  showHierarchy: boolean;
  setShowHierarchy: (v: boolean) => void;
  showLegacyStatic: boolean;
  setShowLegacyStatic: (v: boolean) => void;
  dragMode: "surgical" | "full";
  setDragMode: (v: "surgical" | "full") => void;
};

const labelStyle: React.CSSProperties = {
  fontSize: 10, color: "var(--ink3)", marginBottom: 3, display: "block",
};

const inputStyle: React.CSSProperties = {
  width: "100%", padding: "5px 8px", fontSize: 11,
  background: "var(--l1)", border: "1px solid var(--l2)",
  borderRadius: 4, color: "var(--ink)", outline: "none",
  boxSizing: "border-box",
};

const btnBase: React.CSSProperties = {
  flex: 1, padding: "5px 8px", fontSize: 11, cursor: "pointer",
  background: "var(--l1)", border: "1px solid var(--l2)",
  borderRadius: 4, color: "var(--ink2)", outline: "none", textAlign: "center",
};
const btnActive: React.CSSProperties = {
  background: "var(--accent)", borderColor: "var(--accent)", color: "var(--accentFg, #fff)",
};

const sectionTitle: React.CSSProperties = {
  fontSize: 10, fontWeight: 600, color: "var(--ink3)",
  textTransform: "uppercase", letterSpacing: 0.5,
};

const groupBox: React.CSSProperties = {
  borderTop: "1px solid var(--l2)", paddingTop: 10, marginBottom: 12,
};

const infoLabel: React.CSSProperties = {
  fontSize: 10, color: "var(--ink3)",
};

const infoValue: React.CSSProperties = {
  fontSize: 10, color: "var(--ink)", minWidth: 0,
  overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
  textAlign: "right",
};

function statusColor(status: OperatingPointLayoutStatus): string {
  if (status === "valid") return "var(--ok)";
  if (status === "failed") return "var(--bad)";
  if (status === "partial" || status === "stale" || status === "readyToRun") return "var(--warn, #d19a3a)";
  return "var(--ink3)";
}

function severityColor(severity: "info" | "warning" | "error"): string {
  if (severity === "error") return "var(--bad)";
  if (severity === "warning") return "var(--warn, #d19a3a)";
  return "var(--ink3)";
}

function Toggle({ label, checked, onChange, testId, hint }: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  testId?: string;
  hint?: string;
}) {
  return (
    <div style={{ padding: "4px 0" }}>
      <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
        <input
          type="checkbox"
          checked={checked}
          data-testid={testId}
          onChange={(e) => onChange(e.target.checked)}
          style={{ margin: 0 }}
        />
        <span style={{ fontSize: 11, color: "var(--ink2)" }}>{label}</span>
      </label>
      {hint && (
        <div style={{ fontSize: 9, color: "var(--ink3)", lineHeight: 1.45, marginTop: 2 }}>
          {hint}
        </div>
      )}
    </div>
  );
}

function SelectField<T extends string | number>({ label, value, options, onChange }: {
  label: string;
  value: T;
  options: Array<{ value: T; label: string; desc?: string }>;
  onChange: (v: T) => void;
}) {
  return (
    <div>
      <label style={labelStyle}>{label}</label>
      <select
        value={String(value)}
        onChange={(e) => onChange(options.find((o) => String(o.value) === e.target.value)!.value)}
        style={{ ...inputStyle, cursor: "pointer" }}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value} title={o.desc}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}

/** Number input that reports `undefined` when cleared/empty — lets the
 *  engine fall back to ELK defaults instead of pinning a hard value. */
function OptNumberField({ label, value, onChange, min, max, step, hint }: {
  label: string;
  value: number | undefined;
  onChange: (v: number | undefined) => void;
  min?: number;
  max?: number;
  step?: number;
  hint?: string;
}) {
  return (
    <div>
      <label style={labelStyle}>{label}</label>
      <input
        type="number"
        value={value ?? ""}
        placeholder="default"
        min={min}
        max={max}
        step={step}
        onChange={(e) => {
          const raw = e.target.value;
          if (raw === "") { onChange(undefined); return; }
          const v = Number(raw);
          if (Number.isFinite(v)) onChange(v);
        }}
        style={inputStyle}
      />
      {hint && <div style={{ fontSize: 9, color: "var(--ink3)", lineHeight: 1.4, marginTop: 3 }}>{hint}</div>}
    </div>
  );
}

function VerticalPlacementSection({
  maxDeviceRows,
  setMaxDeviceRows,
  rowLimitMode,
  setRowLimitMode,
}: {
  maxDeviceRows: number | null;
  setMaxDeviceRows: (v: number | null) => void;
  rowLimitMode: "soft" | "strict";
  setRowLimitMode: (v: "soft" | "strict") => void;
}) {
  const { t } = useI18n();
  const radioName = useId();
  const isPreset = maxDeviceRows != null && PRESET_ROWS.includes(maxDeviceRows as (typeof PRESET_ROWS)[number]);
  const [customMode, setCustomMode] = useState<boolean>(() => maxDeviceRows != null && !isPreset);
  const [customDraft, setCustomDraft] = useState<string>(() =>
    maxDeviceRows != null && !isPreset ? String(maxDeviceRows) : "",
  );

  const selectValue = customMode ? "custom" : maxDeviceRows == null ? "auto" : String(maxDeviceRows);
  const parsedCustom = parsePositiveInteger(customDraft);
  const invalidCustom = customMode && parsedCustom === null;

  return (
    <div style={groupBox} data-testid="vertical-placement-section">
      <div style={{ ...sectionTitle, marginBottom: 8 }}>{t("operatingPoint:layout.verticalPlacement")}</div>
      <div style={{ marginBottom: 8 }}>
        <label htmlFor={`${radioName}-rows`} style={labelStyle}>
          {t("operatingPoint:layout.maxDeviceRows")}
        </label>
        <select
          id={`${radioName}-rows`}
          data-testid="max-device-rows-select"
          value={selectValue}
          onChange={(e) => {
            const raw = e.target.value;
            if (raw === "auto") {
              setCustomMode(false);
              setCustomDraft("");
              setMaxDeviceRows(null);
            } else if (raw === "custom") {
              setCustomMode(true);
              setCustomDraft("");
              setMaxDeviceRows(null);
            } else {
              const n = Number(raw);
              setCustomMode(false);
              setCustomDraft("");
              setMaxDeviceRows(Number.isSafeInteger(n) && n > 0 ? n : null);
            }
          }}
          style={{ ...inputStyle, cursor: "pointer" }}
        >
          <option value="auto">{t("operatingPoint:layout.auto")}</option>
          {PRESET_ROWS.map((n) => (
            <option key={n} value={n}>{n}</option>
          ))}
          <option value="custom">{t("operatingPoint:layout.custom")}</option>
        </select>
        {customMode && (
          <div style={{ marginTop: 6 }}>
            <input
              type="text"
              inputMode="numeric"
              aria-label={t("operatingPoint:layout.custom")}
              data-testid="max-device-rows-custom"
              value={customDraft}
              placeholder={t("operatingPoint:layout.customRowsPlaceholder")}
              aria-invalid={invalidCustom}
              onChange={(e) => {
                const text = e.target.value;
                setCustomDraft(text);
                setMaxDeviceRows(parsePositiveInteger(text));
              }}
              style={{
                ...inputStyle,
                borderColor: invalidCustom ? "var(--bad)" : undefined,
              }}
            />
            {invalidCustom && (
              <div role="alert" style={{ fontSize: 9, color: "var(--bad)", marginTop: 3 }}>
                {t("operatingPoint:layout.rowLimitInvalid")}
              </div>
            )}
          </div>
        )}
      </div>
      <div role="radiogroup" aria-label={t("operatingPoint:layout.verticalPlacement")} style={{ display: "flex", gap: 12 }}>
        <label style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 11, color: "var(--ink2)", cursor: "pointer" }}>
          <input
            type="radio"
            name={radioName}
            checked={rowLimitMode === "soft"}
            onChange={() => setRowLimitMode("soft")}
          />
          {t("operatingPoint:layout.modeSoft")}
        </label>
        <label style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 11, color: "var(--ink2)", cursor: "pointer" }}>
          <input
            type="radio"
            name={radioName}
            checked={rowLimitMode === "strict"}
            onChange={() => setRowLimitMode("strict")}
          />
          {t("operatingPoint:layout.modeStrict")}
        </label>
      </div>
      <div style={{ fontSize: 9, color: "var(--ink3)", lineHeight: 1.45, marginTop: 4 }}>
        {rowLimitMode === "strict"
          ? t("operatingPoint:layout.strictNote")
          : t("operatingPoint:layout.softNote")}
      </div>
    </div>
  );
}

function OperatingPointSection({
  enabled, setEnabled, voltageInfluence, setVoltageInfluence,
  showNodeVoltages, setShowNodeVoltages,
  showOperatingRegions, setShowOperatingRegions,
  colorByOperatingRegion, setColorByOperatingRegion,
  resolution, scopeLabel,
  runError, onRunOp, onCancelRun, onConfigure,
}: OperatingPointPanelProps) {
  const { t } = useI18n();
  const config = resolution.config;
  const deck = resolution.deckResult;
  const modelValidation = deck?.diagnostics.modelValidation;
  const modelsConfigured = !!modelValidation
    && modelValidation.missingModels.length === 0
    && modelValidation.models.length > 0;
  const excitationSummary = !config
    ? t("operatingPoint:layout.notConfiguredValue")
    : config.mode === "customTestbench"
      ? t("operatingPoint:dcSetup.modeCustom")
      : summarizeDcExcitation(config) || t("operatingPoint:layout.noExcitation");
  const mappedTotal = resolution.totalCount > 0
    ? `${resolution.mappedCount} / ${resolution.totalCount}`
    : "—";
  const regionEnabled = showOperatingRegions || colorByOperatingRegion;
  const hasRegionData = (resolution.regionPoints?.length ?? 0) > 0;
  const statusText = t(resolution.statusKey);
  const reasonText = resolution.reasonKey
    ? t(resolution.reasonKey)
    : resolution.status === "readyToRun"
      ? t("operatingPoint:layout.reasonNoOperatingPoint")
      : null;
  const fallbackVisible = enabled
    && resolution.status !== "valid"
    && resolution.status !== "partial"
    && resolution.status !== "disabled";
  const canRun = !!config && !!deck?.valid && !resolution.running;
  const mappedConfidences = (resolution.nodeMapping?.entries ?? [])
    .filter((entry) => entry.status === "mapped" || entry.status === "reference")
    .map((entry) => entry.confidence)
    .filter((c): c is number => typeof c === "number" && Number.isFinite(c));
  const minConfidence = mappedConfidences.length > 0 ? Math.min(...mappedConfidences) : undefined;
  const maxConfidence = mappedConfidences.length > 0 ? Math.max(...mappedConfidences) : undefined;
  const staleLines = resolution.staleReasons;

  return (
    <div style={groupBox} data-testid="operating-point-section">
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
        <span style={sectionTitle}>{t("operatingPoint:layout.opSection")}</span>
        <span
          style={{
            fontSize: 9, color: "var(--ink3)", border: "1px solid var(--l2)",
            borderRadius: 999, padding: "1px 6px", whiteSpace: "nowrap",
          }}
        >
          {t("operatingPoint:layout.experimental")}
        </span>
      </div>

      <Toggle
        label={t("operatingPoint:layout.useOperatingPoint")}
        checked={enabled}
        onChange={setEnabled}
      />

      <div style={{ marginBottom: 8 }}>
        <div style={labelStyle}>{t("operatingPoint:layout.voltageInfluence")}</div>
        <div style={{ display: "flex", gap: 4 }} role="radiogroup" aria-label={t("operatingPoint:layout.voltageInfluence")}>
          {(["low", "balanced", "high"] as const).map((value) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={voltageInfluence === value}
              data-testid={`voltage-influence-${value}`}
              onClick={() => setVoltageInfluence(value)}
              style={{ ...btnBase, ...(voltageInfluence === value ? btnActive : {}) }}
            >
              {value === "low"
                ? t("operatingPoint:layout.influenceLow")
                : value === "balanced"
                  ? t("operatingPoint:layout.influenceBalanced")
                  : t("operatingPoint:layout.influenceHigh")}
            </button>
          ))}
        </div>
        <div style={{ fontSize: 9, color: "var(--ink3)", lineHeight: 1.45, marginTop: 3 }}>
          {voltageInfluence === "low"
            ? t("operatingPoint:layout.influenceLowHint")
            : voltageInfluence === "high"
              ? t("operatingPoint:layout.influenceHighHint")
              : t("operatingPoint:layout.influenceBalancedHint")}
        </div>
      </div>

      <Toggle
        label={t("operatingPoint:layout.showNodeVoltages")}
        checked={showNodeVoltages}
        onChange={setShowNodeVoltages}
      />
      <Toggle
        label={t("operatingPoint:region.showRegions")}
        checked={showOperatingRegions}
        onChange={setShowOperatingRegions}
        testId="toggle-show-operating-region"
      />
      <Toggle
        label={t("operatingPoint:region.colorByRegion")}
        checked={colorByOperatingRegion}
        onChange={setColorByOperatingRegion}
        testId="toggle-color-by-operating-region"
      />
      {regionEnabled && !hasRegionData && (
        <div
          role="status"
          data-testid="region-no-data-hint"
          style={{ fontSize: 9, color: "var(--ink3)", lineHeight: 1.45, marginBottom: 4 }}
        >
          {t("operatingPoint:region.noDataNotice")}
        </div>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) minmax(0,1.4fr)", gap: "4px 10px", margin: "6px 0 8px" }}>
        <span style={infoLabel}>{t("operatingPoint:layout.simulationScope")}</span>
        <span style={infoValue} title={scopeLabel}>{scopeLabel || "—"}</span>
        <span style={infoLabel}>{t("operatingPoint:layout.deviceModels")}</span>
        <span style={{ ...infoValue, color: modelsConfigured ? "var(--ok)" : "var(--ink2)" }}>
          {modelsConfigured ? t("operatingPoint:layout.configured") : t("operatingPoint:layout.notConfiguredValue")}
        </span>
        <span style={infoLabel}>{t("operatingPoint:layout.dcExcitation")}</span>
        <span style={infoValue} title={excitationSummary}>{excitationSummary}</span>
        <span style={infoLabel}>{t("operatingPoint:layout.operatingPoint")}</span>
        <span
          data-testid="operating-point-status"
          style={{ ...infoValue, color: statusColor(resolution.status), fontWeight: 600 }}
        >
          {statusText}
        </span>
        <span style={infoLabel}>{t("operatingPoint:layout.mappedNets")}</span>
        <span style={infoValue}>{mappedTotal}</span>
      </div>

      {resolution.reasonKey && (
        <div
          role="status"
          data-testid="operating-point-reason"
          style={{
            fontSize: 9, lineHeight: 1.45, marginBottom: 6,
            color: resolution.status === "failed" ? "var(--bad)" : "var(--warn, #d19a3a)",
          }}
        >
          {reasonText}
        </div>
      )}

      {fallbackVisible && (
        <div
          role="status"
          data-testid="operating-point-fallback"
          style={{
            padding: "5px 7px", borderRadius: 4, marginBottom: 8,
            border: "1px solid var(--warn, #d19a3a)",
            background: "rgba(209,154,58,0.08)",
            color: "var(--warn, #d19a3a)", fontSize: 9, lineHeight: 1.45,
          }}
        >
          <div>
            {t("operatingPoint:layout.fallback", { reason: reasonText ?? statusText })}
          </div>
          <div>{t("operatingPoint:layout.notApplied")}</div>
        </div>
      )}

      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", marginBottom: 8 }}>
        <button
          type="button"
          className="btn"
          data-testid="op-configure-button"
          style={{ fontSize: 10 }}
          onClick={onConfigure}
        >
          {t("operatingPoint:layout.configureInSpice")}
        </button>
        <button
          type="button"
          className="btn"
          data-testid="op-run-button"
          style={{ fontSize: 10 }}
          disabled={!canRun}
          onClick={onRunOp}
        >
          {resolution.running
            ? t("operatingPoint:dcSetup.runningOp")
            : resolution.snapshot
              ? t("operatingPoint:layout.rerun")
              : t("operatingPoint:layout.runOp")}
        </button>
        {resolution.running && (
          <button
            type="button"
            className="btn ghost"
            style={{ fontSize: 10 }}
            onClick={onCancelRun}
          >
            {t("operatingPoint:dcSetup.cancelOp")}
          </button>
        )}
      </div>

      {runError && (
        <div role="alert" style={{ fontSize: 9, color: "var(--bad)", marginBottom: 6 }}>
          {t("operatingPoint:dcSetup.runFailed")}: {runError}
        </div>
      )}

      {(resolution.diagnostics.length > 0 || staleLines.length > 0 || resolution.nodeMapping) && (
        <details style={{ marginTop: 6 }}>
          <summary style={{ cursor: "pointer", fontSize: 10, color: "var(--ink2)" }}>
            {t("operatingPoint:layout.diagnostics")}
          </summary>
          <div style={{ marginTop: 5, display: "grid", gap: 2 }}>
            {staleLines.length > 0 && (
              <div style={{ fontSize: 9, color: "var(--warn, #d19a3a)", lineHeight: 1.4 }}>
                {t("operatingPoint:layout.reasonOutdated")} {staleLines.join(" · ")}
              </div>
            )}
            {minConfidence !== undefined && maxConfidence !== undefined && (
              <div style={{ fontSize: 9, color: "var(--ink3)" }}>
                {t("operatingPoint:layout.confidence")}: {minConfidence.toFixed(2)}
                {maxConfidence !== minConfidence ? `–${maxConfidence.toFixed(2)}` : ""}
              </div>
            )}
            {resolution.diagnostics.slice(0, 50).map((message, index) => (
              <div
                key={`${message.code}:${index}`}
                style={{ fontSize: 9, lineHeight: 1.4, color: severityColor(message.severity) }}
              >
                {message.message}
                {message.heuristic ? " (heuristic)" : ""}
              </div>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}

export function NetlistSettingsPanel({
  open,
  onClose,
  layoutStrategy, setLayoutStrategy,
  layoutDirection, setLayoutDirection, compact,
  compactionLevel, setCompactionLevel,
  layoutEngine, setLayoutEngine,
  layoutShape, setLayoutShape,
  separateIndependentGroups = false, setSeparateIndependentGroups,
  experimentalV4 = false, setExperimentalV4,
  groupingPending = false,
  rails, setRails,
  maxDeviceRows, setMaxDeviceRows,
  rowLimitMode, setRowLimitMode,
  operatingPoint,
  nodeNode, setNodeNode,
  betweenLayers, setBetweenLayers,
  edgeEdge, setEdgeEdge,
  edgeNode, setEdgeNode,
  favorStraightEdges, setFavorStraightEdges,
  showIoPins, setShowIoPins,
  showMosBulk, setShowMosBulk,
  showHierarchy, setShowHierarchy,
  showLegacyStatic, setShowLegacyStatic,
  dragMode, setDragMode,
}: Props) {
  const { t } = useI18n();
  const backdropRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      ref={backdropRef}
      onClick={(e) => {
        if (e.target === backdropRef.current) onClose();
      }}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1100,
        background: "rgba(0,0,0,0.55)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <div
        role="dialog"
        aria-label="Layout settings"
        style={{
          background: "var(--card)",
          border: "1px solid var(--l2)",
          borderRadius: 8,
          boxShadow: "0 8px 32px rgba(0,0,0,0.5)",
          maxWidth: 480,
          width: "90%",
          maxHeight: "80vh",
          overflow: "auto",
          padding: "16px 20px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", marginBottom: 14 }}>
          <span style={{ fontSize: 13, fontWeight: 600, color: "var(--ink)" }}>
            Layout Settings
          </span>
          <div style={{ flex: 1 }} />
          <button className="btn ghost" onClick={onClose} style={{ fontSize: 11, color: "var(--ink3)" }}>
            Esc to close
          </button>
        </div>

        {/* Shared layout */}
        <div style={{ marginBottom: 16, display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={sectionTitle}>
            Layout
          </div>
          <SelectField label="Layout engine" value={layoutEngine} options={LAYOUT_ENGINES} onChange={setLayoutEngine} />
          <SelectField
            label={t("operatingPoint:layout.layoutShape")}
            value={layoutShape}
            options={[
              { value: "legacy", label: t("operatingPoint:layout.shapeLegacy"), desc: t("operatingPoint:layout.shapeLegacyDesc") },
              { value: "analog", label: t("operatingPoint:layout.shapeAnalog"), desc: t("operatingPoint:layout.shapeAnalogDesc") },
              { value: "compact", label: t("operatingPoint:layout.shapeCompact"), desc: t("operatingPoint:layout.shapeCompactDesc") },
              { value: "wide", label: t("operatingPoint:layout.shapeWide"), desc: t("operatingPoint:layout.shapeWideDesc") },
              { value: "custom", label: t("operatingPoint:layout.shapeCustom"), desc: t("operatingPoint:layout.shapeCustomDesc") },
            ]}
            onChange={(v) => setLayoutShape(v as LayoutShapePreference)}
          />
          <SelectField label={t("operatingPoint:layout.powerRails")} value={rails} options={ANALOG_RAILS} onChange={setRails} />
          <div data-testid="independent-groups-section" style={{ borderTop: "1px solid var(--l2)", paddingTop: 8 }}>
            <Toggle
              label={t("operatingPoint:groups.toggle")}
              checked={separateIndependentGroups}
              onChange={setSeparateIndependentGroups ?? (() => {})}
              testId="toggle-separate-independent-groups"
              hint={t("operatingPoint:groups.explanation")}
            />
            <div style={{ fontSize: 9, color: "var(--ink3)", lineHeight: 1.45, margin: "2px 0 4px 24px" }}>
              {t("operatingPoint:groups.note")}
            </div>
            <Toggle
              label={t("operatingPoint:groups.experimentalV4")}
              checked={experimentalV4}
              onChange={setExperimentalV4 ?? (() => {})}
              testId="toggle-experimental-v4"
              hint={t("operatingPoint:groups.experimentalV4Explanation")}
            />
            <div style={{ fontSize: 9, color: "var(--ink3)", lineHeight: 1.45, margin: "2px 0 0 24px" }}>
              {t("operatingPoint:groups.requiresAnalog")}
            </div>
            {groupingPending && (
              <div
                role="status"
                data-testid="grouping-pending-notice"
                style={{
                  marginTop: 5, padding: "4px 6px", borderRadius: 4,
                  border: "1px solid var(--warn, #d19a3a)",
                  background: "rgba(209,154,58,0.08)",
                  color: "var(--warn, #d19a3a)", fontSize: 9, lineHeight: 1.45,
                }}
              >
                {t("operatingPoint:groups.pendingArrange")}
              </div>
            )}
          </div>
          {layoutShape === "custom" && (
            <VerticalPlacementSection
              maxDeviceRows={maxDeviceRows}
              setMaxDeviceRows={setMaxDeviceRows}
              rowLimitMode={rowLimitMode}
              setRowLimitMode={setRowLimitMode}
            />
          )}
          <Toggle label="Show die I/O pins" checked={showIoPins} onChange={setShowIoPins} />
          <Toggle
            label="Show matching MOS bulk pins"
            checked={showMosBulk}
            onChange={setShowMosBulk}
          />
        </div>

        <OperatingPointSection {...operatingPoint} />

        <details open={!compact || undefined}>
          <summary style={{ cursor: "pointer", marginBottom: 10 }}>Advanced layout</summary>
          <div style={{ display: "grid", gap: 10, marginBottom: 12 }}>
            {layoutShape !== "custom" && (
              <VerticalPlacementSection
                maxDeviceRows={maxDeviceRows}
                setMaxDeviceRows={setMaxDeviceRows}
                rowLimitMode={rowLimitMode}
                setRowLimitMode={setRowLimitMode}
              />
            )}
            <SelectField label="Placement strategy" value={layoutStrategy} options={LAYOUT_STRATEGIES} onChange={setLayoutStrategy} />
            {(!compact || layoutEngine === "elk") && <SelectField label="ELK flow direction" value={layoutDirection} options={LAYOUT_DIRECTIONS} onChange={setLayoutDirection} />}
            <SelectField label="Post-compaction" value={compactionLevel} options={COMPACTION_LEVELS} onChange={setCompactionLevel} />
          </div>

          {/* Fine spacing / behavior (interactive engine) */}
          <div style={{ marginBottom: 4 }}>
            <div style={{ ...sectionTitle, marginBottom: 8 }}>
              Fine spacing (Interactive)
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <OptNumberField
                label="Device ↔ device gap"
                value={nodeNode}
                onChange={setNodeNode}
                min={0}
                step={5}
                hint="elk.spacing.nodeNode — default 35 (matches static). Raise for a roomier schematic."
              />
              <OptNumberField
                label="Layer → layer gap"
                value={betweenLayers}
                onChange={setBetweenLayers}
                min={0}
                step={1}
                hint="elk.layered.spacing.nodeNodeBetweenLayers — default 5 (matches static)."
              />
              <OptNumberField
                label="Wire ↔ wire gap"
                value={edgeEdge}
                onChange={setEdgeEdge}
                min={0}
                step={2}
                hint="elk.spacing.edgeEdge — default 10. Higher spreads parallel wires apart."
              />
              <OptNumberField
                label="Wire ↔ device gap"
                value={edgeNode}
                onChange={setEdgeNode}
                min={0}
                step={2}
                hint="elk.spacing.edgeNode — default 12. Higher keeps wires further from symbols."
              />
              <Toggle
                label="Prefer straight edges"
                checked={favorStraightEdges}
                onChange={setFavorStraightEdges}
              />
              <div style={{ marginBottom: 10 }}>
                <div style={labelStyle}>Drag re-route <span style={{ color: "var(--ink4)", fontWeight: 400 }}>(Shift = full)</span></div>
                <div style={{ display: "flex", gap: 4 }}>
                  <button
                    type="button"
                    onClick={() => setDragMode("surgical")}
                    style={{
                      ...btnBase, ...(dragMode === "surgical" ? btnActive : {}),
                    }}
                  >
                    Surgical
                  </button>
                  <button
                    type="button"
                    onClick={() => setDragMode("full")}
                    style={{
                      ...btnBase, ...(dragMode === "full" ? btnActive : {}),
                    }}
                  >
                    Full
                  </button>
                </div>
              </div>
              {!compact && <Toggle
                label="Show hierarchy (floorplan blocks)"
                checked={showHierarchy}
                onChange={setShowHierarchy}
              />}
              <div style={{ fontSize: 9, color: "var(--ink3)", lineHeight: 1.4 }}>
                Fine-tuning applies to the Interactive engine. Changing layout settings re-arranges
                the schematic (locked devices stay put). Clearing a gap box returns the ELK default.
              </div>
            </div>
          </div>
        </details>

        {/* Display — legacy renderer visibility */}
        {!compact && <div style={{ borderTop: "1px solid var(--l2)", paddingTop: 10 }}>
          <div style={{ ...sectionTitle, marginBottom: 8 }}>
            Display
          </div>
          <Toggle
            label="Show legacy static renderer"
            checked={showLegacyStatic}
            onChange={setShowLegacyStatic}
          />
          <div style={{ fontSize: 9, color: "var(--ink3)", lineHeight: 1.4, marginTop: 4 }}>
            The interactive canvas is the default engine. Enable this to restore the legacy
            netlist2svg renderer controls: Static/Interactive toggle, Functional diagram,
            pan/zoom buttons and SVG/PNG/JSON download.
          </div>
        </div>}
      </div>
    </div>
  );
}
