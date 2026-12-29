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

  test("shows a placeholder while running and nothing when idle without data", () => {
    expect(renderToStaticMarkup(<LayoutDiagnosticsPanel diagnostics={null} running />))
      .toContain("Layout diagnostics unavailable");
    expect(renderToStaticMarkup(<LayoutDiagnosticsPanel diagnostics={null} />)).toBe("");
  });
});
