/**
 * LayoutDiagnosticsPanel.tsx — compact, real layout diagnostics for the analog
 * schematic canvas (Gate 7.4) extended with supply-oriented v2 search details.
 *
 * The strip is always visible when diagnostics exist. Expanding it shows the
 * full report with every value taken from the layout result / simulation
 * snapshot — no placeholder metrics are invented.
 */

import type { CSSProperties } from "react";
import type { LayoutDiagnostics, PlacementSearchDiagnostic } from "netlistdraw";
import { useI18n } from "../../i18n/useI18n";

export interface LayoutDiagnosticsPanelProps {
  diagnostics: LayoutDiagnostics | null;
  running?: boolean;
  /** Real simulation duration in ms from the operating-point snapshot. */
  simulationMs?: number;
  /** Visible locked device keys for the current scope (group diagnostics). */
  groupLockedKeys?: readonly string[];
}

const ms = (value: number | undefined) =>
  typeof value === "number" && Number.isFinite(value) ? `${value.toFixed(1)} ms` : "—";

const num = (value: number | undefined, digits = 2) =>
  typeof value === "number" && Number.isFinite(value) ? value.toFixed(digits) : "—";

function railName(search: PlacementSearchDiagnostic): Map<number, string> {
  return new Map(search.supplyRails.map((rail) => [rail.netId, rail.name]));
}

export function LayoutDiagnosticsPanel({
  diagnostics,
  running = false,
  simulationMs,
  groupLockedKeys,
}: LayoutDiagnosticsPanelProps) {
  const { t } = useI18n();
  if (!diagnostics && !running) return null;

  const search = diagnostics?.search;
  const names = search ? railName(search) : new Map<number, string>();
  const nameOf = (netId: number) => names.get(netId) ?? `net${netId}`;
  const domainSummaries = search
    ? search.supplyDomains.map((domain) => {
        const parts: string[] = [];
        if (domain.topRails.length) {
          parts.push(`↑${domain.topRails.map(nameOf).join(",")}`);
        }
        if (domain.bottomRails.length) {
          parts.push(`↓${domain.bottomRails.map(nameOf).join(",")}`);
        }
        if (domain.referenceRails.length) {
          parts.push(`⏚${domain.referenceRails.map(nameOf).join(",")}`);
        }
        return t("operatingPoint:layout.compactRailDomain", {
          id: domain.id,
          rails: parts.join(" ") || t("operatingPoint:layout.compactRailsNone"),
        });
      })
    : [];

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
            {diagnostics.ignoredHints > 0
              ? ` (${t("operatingPoint:layout.compactSkipped", { count: diagnostics.ignoredHints })})`
              : ""}
          </span>
        </>
      )}
      {diagnostics.operatingPoint === "off" && search && (
        <>
          {" · "}
          <span>{t("operatingPoint:layout.compactNoOp")}</span>
        </>
      )}
      {search && (
        <>
          {" · "}
          <span>{t("operatingPoint:layout.compactShape", { shape: search.shape })}</span>
          {" · "}
          <span>
            {search.backendSelected}
            {search.backendFallbackReason ? ` (${t("operatingPoint:layout.compactFallback")})` : ""}
          </span>
          {" · "}
          <span>
            {t("operatingPoint:layout.compactNatural", {
              natural: search.naturalHeight,
              actual: search.selectedHeight ?? diagnostics.actualRows,
            })}
          </span>
          {" · "}
          <span style={{
            color: search.request.requestedRows == null
              ? undefined
              : search.request.satisfied
                ? "var(--ok)"
                : "var(--warn, #d19a3a)",
          }}>
            {search.request.requestedRows != null
              ? search.request.satisfied
                ? t("operatingPoint:layout.compactRequestMet", {
                    rows: search.request.requestedRows,
                    mode: search.request.mode ?? "soft",
                  })
                : t("operatingPoint:layout.compactRequestExceeded", {
                    rows: search.request.requestedRows,
                    mode: search.request.mode ?? "soft",
                  })
              : t("operatingPoint:layout.compactNoLimit")}
          </span>
          {" · "}
          <span title={search.supplyConflicts.join("\n") || undefined}>
            {domainSummaries.length > 0
              ? domainSummaries.join(" | ")
              : t("operatingPoint:layout.compactRailsNone")}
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
  const yesNo = (value: boolean | undefined) =>
    value === undefined
      ? t("operatingPoint:layout.diagNone")
      : value
        ? t("operatingPoint:layout.diagYes")
        : t("operatingPoint:layout.diagNo");

  const selectedCandidate = search
    ? search.candidates.find((candidate) => candidate.id === search.selectedCandidate)
      ?? search.candidates.find((candidate) => candidate.accepted)
    : undefined;

  const components = diagnostics?.components;
  const showGroupDiagnostics = !!components || diagnostics?.placementVersion === "v3";
  const groupLocked = new Set(groupLockedKeys ?? []);

  const debugObject = diagnostics && (search || components)
    ? {
        placementVersion: diagnostics.placementVersion,
        shape: search?.shape,
        requestedShape: search?.requestedShape,
        backend: search
          ? {
              requested: search.backendRequested,
              selected: search.backendSelected,
              fallbackReason: search.backendFallbackReason,
            }
          : undefined,
        dimensions: selectedCandidate
          ? { width: selectedCandidate.width, height: selectedCandidate.height }
          : undefined,
        candidateCount: search?.candidateCount,
        selectedHeight: search?.selectedHeight,
        naturalHeight: search?.naturalHeight,
        baselineRows: search?.baselineRows,
        logicalRows: search?.logicalRows,
        selectedCandidate: search?.selectedCandidate,
        dominanceFiltered: search?.dominanceFiltered,
        cost: search?.cost,
        request: search?.request,
        rejections: search ? search.candidates
          .filter((candidate) => !candidate.accepted)
          .map((candidate) => ({
            id: candidate.id,
            targetRows: candidate.targetRows,
            actualRows: candidate.actualRows,
            reason: candidate.reason,
            costTotal: candidate.cost?.total,
          })) : undefined,
        candidates: search?.candidates,
        rails: search ? {
          mode: search.railMode,
          effective: search.railModeEffective,
          domains: search.supplyDomains,
          rails: search.supplyRails,
          conflicts: search.supplyConflicts,
        } : undefined,
        opRelations: search?.opRelations,
        timings: search?.timings,
        components,
        groupLockedKeys: groupLocked.size > 0 ? [...groupLocked] : undefined,
        warnings: diagnostics.warnings,
        confidenceWarnings: diagnostics.confidenceWarnings,
      }
    : undefined;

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
              maxHeight: 280, minWidth: 270, overflow: "auto",
            }}
          >
            <div style={rowStyle}><span style={labelStyle}>{t("operatingPoint:layout.diagStrategy")}</span><span style={valueStyle}>{diagnostics.strategy}</span></div>
            <div style={rowStyle}><span style={labelStyle}>{t("operatingPoint:layout.diagOperatingPoint")}</span><span style={valueStyle}>{diagnostics.operatingPoint}</span></div>
            <div style={rowStyle}><span style={labelStyle}>{t("operatingPoint:layout.diagBackend")}</span><span style={valueStyle}>{diagnostics.backend}</span></div>
            {diagnostics.placementVersion && (
              <div style={rowStyle}><span style={labelStyle}>{t("operatingPoint:layout.diagPlacementVersion")}</span><span style={valueStyle}>{diagnostics.placementVersion}</span></div>
            )}
            {search && (
              <div style={rowStyle}>
                <span style={labelStyle}>{t("operatingPoint:layout.diagLayoutShape")}</span>
                <span style={valueStyle}>
                  {search.requestedShape && search.requestedShape !== search.shape
                    ? `${search.requestedShape} → ${search.shape}`
                    : search.shape}
                </span>
              </div>
            )}
            {search?.backendFallbackReason && (
              <div style={{ gridColumn: "1 / -1", color: "var(--warn, #d19a3a)" }}>
                {t("operatingPoint:layout.diagBackendFallback")}: {search.backendFallbackReason}
              </div>
            )}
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
            {search && (
              <>
                <div style={rowStyle}><span style={labelStyle}>{t("operatingPoint:layout.diagNaturalHeight")}</span><span style={valueStyle}>{search.naturalHeight}</span></div>
                <div style={rowStyle}><span style={labelStyle}>{t("operatingPoint:layout.diagBaselineRows")}</span><span style={valueStyle}>{search.baselineRows}</span></div>
                <div style={rowStyle}><span style={labelStyle}>{t("operatingPoint:layout.diagSelectedHeight")}</span><span style={valueStyle}>{search.selectedHeight ?? t("operatingPoint:layout.diagNone")}</span></div>
                <div style={rowStyle}><span style={labelStyle}>{t("operatingPoint:layout.diagLogicalRows")}</span><span style={valueStyle}>{search.logicalRows}</span></div>
                <div style={rowStyle}><span style={labelStyle}>{t("operatingPoint:layout.diagCandidateCount")}</span><span style={valueStyle}>{search.candidateCount}</span></div>
                <div style={rowStyle}><span style={labelStyle}>{t("operatingPoint:layout.diagRoutedFinalists")}</span><span style={valueStyle}>{search.routedFinalists}</span></div>
                <div style={rowStyle}><span style={labelStyle}>{t("operatingPoint:layout.diagDominanceFiltered")}</span><span style={valueStyle}>{search.dominanceFiltered}</span></div>
                <div style={rowStyle}><span style={labelStyle}>{t("operatingPoint:layout.diagSelectedCandidate")}</span><span style={valueStyle}>{search.selectedCandidate ?? t("operatingPoint:layout.diagNone")}</span></div>
                {search.lockedRowsVerified !== undefined && (
                  <div style={rowStyle}><span style={labelStyle}>{t("operatingPoint:layout.diagLockedRows")}</span><span style={valueStyle}>{yesNo(search.lockedRowsVerified)}</span></div>
                )}
                <div style={rowStyle}><span style={labelStyle}>{t("operatingPoint:layout.diagRequestBinding")}</span><span style={valueStyle}>{yesNo(search.request.binding)}</span></div>
                <div style={rowStyle}><span style={labelStyle}>{t("operatingPoint:layout.diagSearchAttempted")}</span><span style={valueStyle}>{yesNo(search.request.searchAttempted)}</span></div>
                <div style={rowStyle}><span style={labelStyle}>{t("operatingPoint:layout.diagGeometryChanged")}</span><span style={valueStyle}>{yesNo(search.request.geometryChanged)}</span></div>
                <div style={rowStyle}><span style={labelStyle}>{t("operatingPoint:layout.diagRequestSatisfied")}</span><span style={valueStyle}>{yesNo(search.request.satisfied)}</span></div>
                {search.strictFailureReason && (
                  <div style={{ gridColumn: "1 / -1", color: "var(--bad)" }}>
                    {t("operatingPoint:layout.diagStrictFailureReason")}: {search.strictFailureReason}
                  </div>
                )}
                <div style={rowStyle}><span style={labelStyle}>{t("operatingPoint:layout.diagRailMode")}</span><span style={valueStyle}>{search.railMode}</span></div>
                {search.supplyDomains.length === 0 && (
                  <div style={rowStyle}><span style={labelStyle}>{t("operatingPoint:layout.diagRailsByDomain")}</span><span style={valueStyle}>{t("operatingPoint:layout.compactRailsNone")}</span></div>
                )}
                {search.supplyDomains.map((domain) => (
                  <div key={`domain-${domain.id}`} style={{ gridColumn: "1 / -1", fontSize: 9, lineHeight: 1.45 }}>
                    <strong>{domain.id}</strong>
                    {domain.topRails.length > 0 && (
                      <> · {t("operatingPoint:layout.diagRailTop")}: {domain.topRails.map(nameOf).join(", ")}</>
                    )}
                    {domain.bottomRails.length > 0 && (
                      <> · {t("operatingPoint:layout.diagRailBottom")}: {domain.bottomRails.map(nameOf).join(", ")}</>
                    )}
                    {domain.referenceRails.length > 0 && (
                      <> · {t("operatingPoint:layout.diagRailReference")}: {domain.referenceRails.map(nameOf).join(", ")}</>
                    )}
                  </div>
                ))}
                <div style={rowStyle}><span style={labelStyle}>{t("operatingPoint:layout.diagOpAccepted")}</span><span style={valueStyle}>{search.opRelations.accepted}</span></div>
                <div style={rowStyle}><span style={labelStyle}>{t("operatingPoint:layout.diagOpRejected")}</span><span style={valueStyle}>{search.opRelations.rejected}</span></div>
                <div style={rowStyle}><span style={labelStyle}>{t("operatingPoint:layout.diagOpViolations")}</span><span style={valueStyle}>{search.opRelations.violations}</span></div>
                {search.cost && (
                  <div style={{ gridColumn: "1 / -1", marginTop: 2 }}>
                    <div style={labelStyle}>{t("operatingPoint:layout.diagCost")}</div>
                    <div style={{ display: "grid", gridTemplateColumns: "auto auto", gap: "1px 10px" }}>
                      <span>{t("operatingPoint:layout.diagCostStructural")}</span><span style={valueStyle}>{num(search.cost.structuralPenalty)}</span>
                      <span>{t("operatingPoint:layout.diagCostVoltage")}</span><span style={valueStyle}>{num(search.cost.voltagePenalty)}</span>
                      <span>{t("operatingPoint:layout.diagCostCrossings")}</span><span style={valueStyle}>{num(search.cost.crossings)}</span>
                      <span>{t("operatingPoint:layout.diagCostWireLength")}</span><span style={valueStyle}>{num(search.cost.wireLength)}</span>
                      <span>{t("operatingPoint:layout.diagCostBends")}</span><span style={valueStyle}>{num(search.cost.bends)}</span>
                      <span>{t("operatingPoint:layout.diagCostSignalDirection")}</span><span style={valueStyle}>{num(search.cost.signalDirection)}</span>
                      <span>{t("operatingPoint:layout.diagCostHeight")}</span><span style={valueStyle}>{num(search.cost.heightPreference)}</span>
                      <span>{t("operatingPoint:layout.diagCostWhitespace")}</span><span style={valueStyle}>{num(search.cost.excessWhitespace)}</span>
                      <span>{t("operatingPoint:layout.diagCostSoftRowExcess")}</span><span style={valueStyle}>{num(search.cost.softRowExcess)}</span>
                      <span>{t("operatingPoint:layout.diagCostTotal")}</span><span style={valueStyle}>{num(search.cost.total)}</span>
                    </div>
                  </div>
                )}
                {search.candidates.length > 0 && (
                  <div style={{ gridColumn: "1 / -1", marginTop: 2 }}>
                    <div style={labelStyle}>{t("operatingPoint:layout.diagCandidates")}</div>
                    <ul style={{ margin: "2px 0 0", paddingLeft: 14 }}>
                      {search.candidates.map((candidate) => (
                        <li key={candidate.id}>
                          {candidate.id}: {candidate.targetRows}→{candidate.actualRows} rows
                          {candidate.accepted ? "" : ` (${candidate.reason ?? "rejected"})`}
                          {candidate.routed ? " · routed" : " · unrouted"}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                <div style={{ gridColumn: "1 / -1", marginTop: 2 }}>
                  <div style={labelStyle}>{t("operatingPoint:layout.diagTimings")}</div>
                  <div style={{ display: "grid", gridTemplateColumns: "auto auto", gap: "1px 10px" }}>
                    <span>{t("operatingPoint:layout.diagAnalysisTime")}</span><span style={valueStyle}>{ms(search.timings.analysisMs)}</span>
                    <span>{t("operatingPoint:layout.diagCandidatesTime")}</span><span style={valueStyle}>{ms(search.timings.candidatesMs)}</span>
                    <span>{t("operatingPoint:layout.diagRoutingTime")}</span><span style={valueStyle}>{ms(search.timings.routingMs)}</span>
                    <span>{t("operatingPoint:layout.diagTotalTime")}</span><span style={valueStyle}>{ms(search.timings.totalMs)}</span>
                  </div>
                </div>
              </>
            )}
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
            {showGroupDiagnostics && (
              <div
                data-testid="layout-diagnostics-groups"
                style={{ gridColumn: "1 / -1", marginTop: 4, paddingTop: 4, borderTop: "1px dashed var(--l2)" }}
              >
                <div style={{ ...labelStyle, fontWeight: 600 }}>{t("operatingPoint:groups.diagTitle")}</div>
                {components ? (
                  <>
                    <div>{t("operatingPoint:groups.diagGroups")}: {components.groups.length}</div>
                    <div>
                      {t("operatingPoint:groups.diagExcluded")}:{" "}
                      {components.excluded.length > 0
                        ? components.excluded.map(nameOf).join(", ")
                        : t("operatingPoint:groups.noExcluded")}
                    </div>
                    <div>{t("operatingPoint:groups.diagElapsed")}: {ms(components.elapsedMs)}</div>
                    <div>{t("operatingPoint:groups.diagReasons")}: {t("operatingPoint:groups.policy")}</div>
                    <div>
                      {t("operatingPoint:groups.diagViolations")}:{" "}
                      {components.violations.length > 0
                        ? components.violations.join("; ")
                        : t("operatingPoint:groups.noViolations")}
                    </div>
                    <ul style={{ margin: "2px 0 0", paddingLeft: 14 }}>
                      {components.groups.map((group, index) => {
                        const lockedCount = group.members.filter((key) => groupLocked.has(key)).length;
                        return (
                          <li key={`group-${index}`} data-testid={`layout-diagnostics-group-${index}`}>
                            <strong>{t("operatingPoint:groups.groupLabel", { index: index + 1 })}</strong>
                            {" · "}
                            {t("operatingPoint:groups.members", { count: group.members.length })}
                            {group.service ? ` · ${t("operatingPoint:groups.service")}` : ""}
                            {lockedCount > 0 ? ` · ${t("operatingPoint:groups.lockCount", { count: lockedCount })}` : ""}
                            <div>
                              {t("operatingPoint:groups.diagMembers")}: {group.members.join(", ")}
                            </div>
                            <div>
                              {t("operatingPoint:groups.diagSignals")}:{" "}
                              {group.signals.length > 0 ? group.signals.map(nameOf).join(", ") : "—"}
                            </div>
                            {group.bbox && (
                              <div>
                                {t("operatingPoint:groups.bbox", {
                                  left: Math.round(group.bbox.left),
                                  top: Math.round(group.bbox.top),
                                  right: Math.round(group.bbox.right),
                                  bottom: Math.round(group.bbox.bottom),
                                })}
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </>
                ) : (
                  <div>{t("operatingPoint:groups.noGroups")}</div>
                )}
                <div style={{ marginTop: 3 }}>
                  {t("operatingPoint:groups.diagGraphNote")}: {t("operatingPoint:groups.graphDistinction")}
                </div>
              </div>
            )}
            <div style={rowStyle}><span style={labelStyle}>{t("operatingPoint:layout.diagSimulationTime")}</span><span style={valueStyle}>{ms(simulationMs)}</span></div>
            <div style={rowStyle}><span style={labelStyle}>{t("operatingPoint:layout.diagPlacementTime")}</span><span style={valueStyle}>{ms(diagnostics.placementMs)}</span></div>
            <div style={rowStyle}><span style={labelStyle}>{t("operatingPoint:layout.diagRoutingTime")}</span><span style={valueStyle}>{ms(diagnostics.routingMs)}</span></div>
            {diagnostics.ignored.length > 0 && (
              <div style={{ gridColumn: "1 / -1", marginTop: 2 }}>
                <div style={labelStyle}>{t("operatingPoint:layout.diagIgnoredHints")}</div>
                <ul style={{ margin: "2px 0 0", paddingLeft: 14 }}>
                  {diagnostics.ignored.map((hint, index) => (
                    <li key={`${hint.name}:${index}`}>{hint.name}: {hint.reason}</li>
                  ))}
                </ul>
              </div>
            )}
            {warnings.length > 0 && (
              <div style={{ gridColumn: "1 / -1", marginTop: 2 }}>
                <div style={labelStyle}>{t("operatingPoint:layout.diagWarnings")}</div>
                <ul style={{ margin: "2px 0 0", paddingLeft: 14 }}>
                  {warnings.map((warning, index) => <li key={index}>{warning}</li>)}
                </ul>
              </div>
            )}
            {debugObject && (
              <details style={{ gridColumn: "1 / -1", marginTop: 4 }}>
                <summary style={{ cursor: "pointer" }}>{t("operatingPoint:layout.diagDebugJson")}</summary>
                <pre
                  data-testid="layout-diagnostics-debug-json"
                  style={{ margin: "4px 0 0", whiteSpace: "pre-wrap", wordBreak: "break-word", fontSize: 8, lineHeight: 1.35 }}
                >
                  {JSON.stringify(debugObject, null, 2)}
                </pre>
              </details>
            )}
          </div>
        )}
      </details>
    </div>
  );
}
