/**
 * LayoutDiagnosticsPanel.tsx — compact, real layout diagnostics for the analog
 * schematic canvas (Gate 7.4).
 *
 * The strip is always visible when diagnostics exist. Expanding it shows the
 * full report with every value taken from the layout result / simulation
 * snapshot — no placeholder metrics are invented.
 */

import type { CSSProperties } from "react";
import type { LayoutDiagnostics } from "netlistdraw";
import { useI18n } from "../../i18n/useI18n";

export interface LayoutDiagnosticsPanelProps {
  diagnostics: LayoutDiagnostics | null;
  running?: boolean;
  /** Real simulation duration in ms from the operating-point snapshot. */
  simulationMs?: number;
}

const ms = (value: number | undefined) =>
  typeof value === "number" && Number.isFinite(value) ? `${value.toFixed(1)} ms` : "—";

export function LayoutDiagnosticsPanel({
  diagnostics,
  running = false,
  simulationMs,
}: LayoutDiagnosticsPanelProps) {
  const { t } = useI18n();
  if (!diagnostics && !running) return null;

  const summary = diagnostics?.strictFailure && diagnostics.requestedRows != null ? (
    <span style={{ fontWeight: 600 }}>
      {t("operatingPoint:layout.strictFailure", {
        rows: diagnostics.requestedRows,
        actual: diagnostics.actualRows,
      })}
    </span>
  ) : diagnostics ? (
    <>
      <span>{t("operatingPoint:layout.compactRows", { rows: diagnostics.actualRows })}</span>
      {diagnostics.requestedRows != null && (
        <>
          {" · "}
          <span style={{ color: diagnostics.rowLimitSatisfied ? "var(--ok)" : "var(--warn, #d19a3a)" }}>
            {diagnostics.rowLimitSatisfied
              ? t("operatingPoint:layout.compactLimitMet", { rows: diagnostics.requestedRows })
              : t("operatingPoint:layout.compactLimitExceeded", { rows: diagnostics.requestedRows })}
          </span>
        </>
      )}
      {diagnostics.operatingPoint !== "off" && (
        <>
          {" · "}
          <span>
            {t("operatingPoint:layout.compactOp", {
              mapped: diagnostics.mappedNets,
              total: diagnostics.totalNets,
            })}
          </span>
        </>
      )}
    </>
  ) : (
    <span>{t("operatingPoint:layout.compactNoData")}</span>
  );

  const rowStyle: CSSProperties = { display: "contents" };
  const labelStyle: CSSProperties = { color: "var(--ink3)" };
  const valueStyle: CSSProperties = { textAlign: "right", whiteSpace: "nowrap" };
  const warnings = diagnostics
    ? [...new Set([...diagnostics.warnings, ...diagnostics.confidenceWarnings])]
    : [];

  return (
    <div
      data-testid="layout-diagnostics-strip"
      role={diagnostics?.strictFailure ? "alert" : "status"}
      style={{
        position: "absolute", left: 8, bottom: 8, zIndex: 2,
        maxWidth: "calc(100% - 16px)", borderRadius: 4,
        border: `1px solid ${diagnostics?.strictFailure ? "var(--bad)" : "var(--l2)"}`,
        background: "var(--card)",
        color: diagnostics?.strictFailure ? "var(--bad)" : "var(--ink3)",
        fontSize: 9, lineHeight: 1.4,
      }}
      title={diagnostics?.warnings.join("\n") || undefined}
    >
      <details data-testid="layout-diagnostics-details">
        <summary
          data-testid="layout-diagnostics-summary"
          style={{ cursor: "pointer", padding: "4px 8px", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}
        >
          {summary}
        </summary>
        {diagnostics && (
          <div
            data-testid="layout-diagnostics-body"
            style={{
              display: "grid", gridTemplateColumns: "auto auto", gap: "2px 10px",
              padding: "6px 8px", borderTop: "1px solid var(--l2)",
              background: "var(--card)", color: "var(--ink2, var(--ink3))",
              maxHeight: 240, minWidth: 270, overflow: "auto",
            }}
          >
            <div style={rowStyle}><span style={labelStyle}>{t("operatingPoint:layout.diagStrategy")}</span><span style={valueStyle}>{diagnostics.strategy}</span></div>
            <div style={rowStyle}><span style={labelStyle}>{t("operatingPoint:layout.diagOperatingPoint")}</span><span style={valueStyle}>{diagnostics.operatingPoint}</span></div>
            <div style={rowStyle}><span style={labelStyle}>{t("operatingPoint:layout.diagBackend")}</span><span style={valueStyle}>{diagnostics.backend}</span></div>
            <div style={rowStyle}><span style={labelStyle}>{t("operatingPoint:layout.diagMappedNets")}</span><span style={valueStyle}>{`${diagnostics.mappedNets} / ${diagnostics.totalNets}`}</span></div>
            <div style={rowStyle}><span style={labelStyle}>{t("operatingPoint:layout.diagUsableHints")}</span><span style={valueStyle}>{diagnostics.usableHints}</span></div>
            <div style={rowStyle}><span style={labelStyle}>{t("operatingPoint:layout.diagIgnoredHints")}</span><span style={valueStyle}>{diagnostics.ignoredHints}</span></div>
            {diagnostics.influence && (
              <div style={rowStyle}><span style={labelStyle}>{t("operatingPoint:layout.diagInfluence")}</span><span style={valueStyle}>{diagnostics.influence}</span></div>
            )}
            <div style={rowStyle}><span style={labelStyle}>{t("operatingPoint:layout.diagRequestedRows")}</span><span style={valueStyle}>{diagnostics.requestedRows ?? t("operatingPoint:layout.diagNone")}</span></div>
            <div style={rowStyle}><span style={labelStyle}>{t("operatingPoint:layout.diagActualRows")}</span><span style={valueStyle}>{diagnostics.actualRows}</span></div>
            <div style={rowStyle}>
              <span style={labelStyle}>{t("operatingPoint:layout.diagRowLimit")}</span>
              <span style={{ ...valueStyle, color: diagnostics.requestedRows == null ? undefined : diagnostics.rowLimitSatisfied ? "var(--ok)" : "var(--warn, #d19a3a)" }}>
                {diagnostics.requestedRows == null
                  ? t("operatingPoint:layout.diagNone")
                  : diagnostics.rowLimitSatisfied
                    ? t("operatingPoint:layout.diagRowSatisfied")
                    : t("operatingPoint:layout.diagRowExceeded")}
              </span>
            </div>
            <div style={rowStyle}><span style={labelStyle}>{t("operatingPoint:layout.diagOpOrientations")}</span><span style={valueStyle}>{t("operatingPoint:layout.diagDevices", { count: diagnostics.opOrientations })}</span></div>
            <div style={rowStyle}><span style={labelStyle}>{t("operatingPoint:layout.diagOpOrdering")}</span><span style={valueStyle}>{t("operatingPoint:layout.diagRelations", { count: diagnostics.opOrderingRelations })}</span></div>
            <div style={rowStyle}>
              <span style={labelStyle}>{t("operatingPoint:layout.diagSemanticGroups")}</span>
              <span style={valueStyle}>
                {t("operatingPoint:layout.diagGroupsPreserved", {
                  preserved: diagnostics.semanticGroupsPreserved,
                  total: diagnostics.semanticGroups,
                })}
              </span>
            </div>
            <div style={rowStyle}><span style={labelStyle}>{t("operatingPoint:layout.diagSimulationTime")}</span><span style={valueStyle}>{ms(simulationMs)}</span></div>
            <div style={rowStyle}><span style={labelStyle}>{t("operatingPoint:layout.diagPlacementTime")}</span><span style={valueStyle}>{ms(diagnostics.placementMs)}</span></div>
            <div style={rowStyle}><span style={labelStyle}>{t("operatingPoint:layout.diagRoutingTime")}</span><span style={valueStyle}>{ms(diagnostics.routingMs)}</span></div>
            {warnings.length > 0 && (
              <div style={{ gridColumn: "1 / -1", marginTop: 2 }}>
                <div style={labelStyle}>{t("operatingPoint:layout.diagWarnings")}</div>
                <ul style={{ margin: "2px 0 0", paddingLeft: 14 }}>
                  {warnings.map((warning, index) => <li key={index}>{warning}</li>)}
                </ul>
              </div>
            )}
          </div>
        )}
      </details>
    </div>
  );
}
