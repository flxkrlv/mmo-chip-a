import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import type { LayoutDiagnostics } from "netlistdraw";
import { LayoutDiagnosticsPanel } from "./LayoutDiagnosticsPanel";

const diagnostics: LayoutDiagnostics = {
  strategy: "Semantic + OP",
  operatingPoint: "valid",
  backend: "semantic",
  mappedNets: 43,
  totalNets: 46,
  usableHints: 39,
  ignoredHints: 4,
  ignored: [],
  influence: "balanced",
  requestedRows: 4,
  actualRows: 4,
  rowLimitMode: "strict",
  rowLimitSatisfied: true,
  rowLimitApplied: false,
  rowViolations: 0,
  opOrientations: 12,
  opOrderingRelations: 8,
  semanticGroups: 6,
  semanticGroupsPreserved: 6,
  placementMs: 1.25,
  routingMs: 2.5,
  warnings: ["soft note"],
  confidenceWarnings: ["low confidence 0.40"],
};

describe("LayoutDiagnosticsPanel", () => {
  test("renders real compact and expanded diagnostics fields", () => {
    const markup = renderToStaticMarkup(
      <LayoutDiagnosticsPanel diagnostics={diagnostics} simulationMs={12.34} />,
    );
    expect(markup).toContain('data-testid="layout-diagnostics-strip"');
    expect(markup).toContain("4 rows");
    expect(markup).toContain("limit 4 met");
    expect(markup).toContain("OP 43/46 nets");
    for (const expected of [
      "Semantic + OP", "valid", "semantic", "43 / 46", "39", "4", "balanced",
      "12 devices", "8 relations", "6 / 6 preserved", "12.3 ms", "1.3 ms", "2.5 ms",
      "low confidence 0.40", "soft note",
    ]) {
      expect(markup).toContain(expected);
    }
  });

  test("strict failure is explicitly reported and never presented as success", () => {
    const markup = renderToStaticMarkup(
      <LayoutDiagnosticsPanel
        diagnostics={{
          ...diagnostics,
          actualRows: 6,
          rowLimitSatisfied: false,
          strictFailure: true,
          rowViolations: 2,
          warnings: ["Strict row limit 4 could not be satisfied (actual 6)."],
        }}
      />,
    );
    expect(markup).toContain("Strict row limit 4 was not met (actual 6 rows).");
    expect(markup).toContain('role="alert"');
    expect(markup).not.toContain("limit 4 met");
    expect(markup).not.toContain("4 rows");
    expect(markup).toContain("Exceeded");
  });

  test("renders v2 search diagnostics: shape, rails, request flags, cost and debug JSON", () => {
    const v2: LayoutDiagnostics = {
      ...diagnostics,
      strategy: "Semantic v2 (analog)",
      backend: "semantic",
      layoutShape: "analog",
      placementVersion: "v2",
      search: {
        shape: "legacy",
        requestedShape: "analog",
        backendRequested: "auto",
        backendSelected: "semantic",
        backendFallbackReason: "v2 declined; legacy semantic path used",
        naturalHeight: 7,
        baselineRows: 12,
        selectedHeight: 6,
        logicalRows: 5,
        candidateCount: 3,
        routedFinalists: 2,
        selectedCandidate: "cand-6",
        dominanceFiltered: 1,
        cost: {
          structuralPenalty: 1.5,
          voltagePenalty: 0.25,
          crossings: 3,
          wireLength: 123.4,
          bends: 8,
          signalDirection: 0.5,
          heightPreference: 2,
          excessWhitespace: 4.5,
          softRowExcess: 0,
          total: 42.5,
        },
        request: {
          requestedRows: 6,
          mode: "strict",
          binding: true,
          searchAttempted: true,
          geometryChanged: true,
          satisfied: true,
        },
        candidates: [
          {
            id: "cand-6",
            targetRows: 6,
            actualRows: 6,
            width: 640,
            height: 480,
            accepted: true,
            routed: true,
          },
          {
            id: "cand-5",
            targetRows: 5,
            actualRows: 7,
            width: 520,
            height: 560,
            accepted: false,
            reason: "strict limit exceeded",
            routed: false,
          },
        ],
        supplyRails: [
          { netId: 1, name: "AVDD", role: "top", provenance: [{ kind: "name", confidence: 0.9 }], connections: 4 },
          { netId: 2, name: "AVSS", role: "bottom", provenance: [{ kind: "name", confidence: 0.9 }], connections: 4 },
        ],
        supplyDomains: [{
          id: "analog",
          topRails: [1],
          bottomRails: [2],
          referenceRails: [],
          devices: ["M1", "M2"],
          provenance: {},
        }],
        supplyConflicts: [],
        railMode: "auto",
        railModeEffective: { AVDD: "continuous", AVSS: "continuous" },
        opRelations: { accepted: 5, rejected: 2, violations: 0 },
        lockedRowsVerified: true,
        timings: { analysisMs: 1.1, candidatesMs: 4.4, routingMs: 6.6, totalMs: 12.1 },
      },
    };
    const markup = renderToStaticMarkup(
      <LayoutDiagnosticsPanel diagnostics={v2} simulationMs={9.5} />,
    );
    expect(markup).toContain("shape legacy");
    expect(markup).toContain("analog → legacy");
    expect(markup).toContain("natural 7 / actual 6 rows");
    expect(markup).toContain("request 6 strict met");
    expect(markup).toContain("AVDD");
    expect(markup).toContain("AVSS");
    expect(markup).toContain("v2 declined; legacy semantic path used");
    expect(markup).toContain("cand-6");
    expect(markup).toContain("strict limit exceeded");
    expect(markup).toContain("Request binding");
    expect(markup).toContain("Geometry changed");
    expect(markup).toContain("Debug JSON");
    expect(markup).toContain('data-testid="layout-diagnostics-debug-json"');
    expect(markup).toContain("&quot;candidateCount&quot;: 3");
    expect(markup).toContain("&quot;total&quot;: 42.5");
    expect(markup).toContain("&quot;width&quot;: 640");
  });

  test("shows a placeholder while running and nothing when idle without data", () => {
    expect(renderToStaticMarkup(<LayoutDiagnosticsPanel diagnostics={null} running />))
      .toContain("Layout diagnostics unavailable");
    expect(renderToStaticMarkup(<LayoutDiagnosticsPanel diagnostics={null} />)).toBe("");
  });

  test("renders independent-group diagnostics, locks, bbox, graph distinction and debug JSON", () => {
    const v3: LayoutDiagnostics = {
      ...diagnostics,
      placementVersion: "v3",
      components: {
        groups: [
          {
            members: ["M1", "M2"],
            signals: [3, 5],
            service: false,
            bbox: { left: 10.4, right: 120.6, top: 20.2, bottom: 80.9 },
          },
          {
            members: ["M3"],
            signals: [],
            service: true,
          },
        ],
        excluded: [1, 2],
        violations: [],
        elapsedMs: 1.234,
      },
    };
    const markup = renderToStaticMarkup(
      <LayoutDiagnosticsPanel diagnostics={v3} groupLockedKeys={["M1"]} />,
    );
    expect(markup).toContain('data-testid="layout-diagnostics-groups"');
    expect(markup).toContain("Independent groups");
    expect(markup).toContain("Groups: 2");
    expect(markup).toContain("Excluded rails: net1, net2");
    expect(markup).toContain("Grouping time: 1.2 ms");
    expect(markup).toContain("Residual conflicts: none");
    expect(markup).toContain('data-testid="layout-diagnostics-group-0"');
    expect(markup).toContain("M1, M2");
    expect(markup).toContain("Members: M1, M2");
    expect(markup).toContain("Signals: net3, net5");
    expect(markup).toContain("1 locked");
    expect(markup).toContain("bbox 10, 20 – 121, 81");
    expect(markup).toContain("rail-only");
    expect(markup).toContain("Graph Hide VDD/GND distinction");
    expect(markup).toContain("Graph visually filters");
    expect(markup).toContain("&quot;components&quot;");
    expect(markup).toContain("&quot;groupLockedKeys&quot;");
    expect(markup).toContain("M1");
  });

  test("shows group diagnostics with violations and v3 no-groups note", () => {
    const failed: LayoutDiagnostics = {
      ...diagnostics,
      placementVersion: "v3",
      components: {
        groups: [{ members: ["M1"], signals: [7], service: false }],
        excluded: [],
        violations: ["group 1 overlaps group 2"],
        elapsedMs: 0.4,
      },
    };
    const withViolations = renderToStaticMarkup(<LayoutDiagnosticsPanel diagnostics={failed} />);
    expect(withViolations).toContain("Excluded rails: none");
    expect(withViolations).toContain("group 1 overlaps group 2");
    expect(withViolations).not.toContain("Residual conflicts: none");

    const noGroups = renderToStaticMarkup(
      <LayoutDiagnosticsPanel diagnostics={{ ...diagnostics, placementVersion: "v3" }} />,
    );
    expect(noGroups).toContain('data-testid="layout-diagnostics-groups"');
    expect(noGroups).toContain("No grouping performed");

    const legacy = renderToStaticMarkup(<LayoutDiagnosticsPanel diagnostics={diagnostics} />);
    expect(legacy).not.toContain('data-testid="layout-diagnostics-groups"');
  });
});
