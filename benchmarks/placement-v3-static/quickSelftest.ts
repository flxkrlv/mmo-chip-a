/**
 * Focused selftest for benchmark:quick argument parsing, ID resolution,
 * table formatting and regression snapshot freshness. Run:
 *   npm run benchmark:quick:selftest
 */
import assert from "node:assert/strict";
import {
  formatQuickTable,
  formatRegressionTable,
  parseQuickArgs,
  quickRowFrom,
  resolveCircuitId,
  snapshotFreshness,
  type QuickRow,
} from "./quick";

// Argument parsing: paired examples and ambiguous/invalid input.
const a = parseQuickArgs(["--circuit", "p19", "--compare", "v3", "v4"]);
assert.deepEqual(a.circuits, ["p19"]);
assert.deepEqual(a.compare, ["v3", "v4"]);
assert.equal(a.op, "off");
assert.equal(a.regressionsOnly, false);
assert.deepEqual(parseQuickArgs(["--regressions-only"]).regressionsOnly, true);
assert.equal(parseQuickArgs(["--candidate-trace", "p17"]).traceCircuit, "p17");
assert.deepEqual(parseQuickArgs(["--compare=v3,v4", "--circuit=p17,p19", "--op", "balanced"]).circuits, ["p17", "p19"]);
assert.equal(parseQuickArgs(["--op=balanced"]).op, "balanced");
assert.throws(() => parseQuickArgs(["--compare", "v9"]), /Unknown compare candidate/);
assert.throws(() => parseQuickArgs(["--circuit"]), /requires a value/);
assert.throws(() => parseQuickArgs(["--regressions-only", "--circuit", "p19"]), /cannot be combined/);
assert.throws(() => parseQuickArgs(["--nope"]), /Unknown argument/);

// ID resolution: exact > unique prefix; ambiguity must fail loudly.
const ids = ["p17-fully-diff-ota-cmfb", "p19-dual-domain-ota-pair", "p10-par-14-d2", "p11-par-15-d2", "cmos-inverter"];
assert.equal(resolveCircuitId("p19", ids), "p19-dual-domain-ota-pair");
assert.equal(resolveCircuitId("p17", ids), "p17-fully-diff-ota-cmfb");
assert.equal(resolveCircuitId("cmos-inverter", ids), "cmos-inverter");
assert.equal(resolveCircuitId("CMOS", ids), "cmos-inverter");
assert.throws(() => resolveCircuitId("p1", ids), /Ambiguous circuit ID "p1" matches 4/);
assert.throws(() => resolveCircuitId("zzz", ids), /Unknown circuit ID/);

// Row extraction: missing core fields become N/A with a reason, not fake zeros.
const row = quickRowFrom("p19", "v4", {
  status: "ok", options: { experimentalV4: true }, graphPass: true, electricalEquivalenceViolations: [],
  newConcreteViolations: [], wallMs: 12.5,
  metrics: {
    wireLengthTotal: 100, crossings: 2, bends: 3, bboxWidth: 400, bboxHeight: 200, rows: 4,
    labelOverlaps: 0, labelWireOverlaps: 1,
  },
  diag: { measuredSceneRows: 5 },
}, {
  layout: {
    diagnostics: {
      backend: "semantic", placementVersion: "v3",
      search: { opRelations: { accepted: 5, rejected: 2, violations: 1 } },
      components: { groups: [{ members: ["M1"] }, { members: ["M2"] }], excluded: [1, 2, 3], violations: [], elapsedMs: 0.5 },
    },
  },
}, { opRequested: true, opHintsAvailable: true });
assert.equal(row.rows, 5);
assert.equal(row.opViolations, 1);
assert.equal(row.opApplicable, 7);
assert.equal(row.groups, 2);
assert.equal(row.excludedRails, 3);
assert.equal(row.electricalPass, true);
assert.equal(row.opNote, undefined);
const table = formatQuickTable([row]);
assert.match(table, /p19\s+v4\s+ok\s+5\s+400x200\s+100\s+2\s+3\s+0\/1\s+1\/7/);
const missing = quickRowFrom("x", "v3", {
  status: "ok", options: {}, graphPass: true, electricalEquivalenceViolations: [], newConcreteViolations: [], wallMs: 1, diag: {},
}, { layout: { diagnostics: {} } }, { opRequested: false, opHintsAvailable: false });
assert.equal(missing.opViolations, undefined);
assert.match(missing.opNote ?? "", /core did not report opRelations/);
const failed = quickRowFrom("x", "v3", {
  status: "ok", options: {}, graphPass: false, graphViolations: ["net 1 split"], electricalEquivalenceViolations: [],
  newConcreteViolations: [], wallMs: 1, diag: {}, metrics: { wireLengthTotal: 1, crossings: 0, bends: 0, bboxWidth: 1, bboxHeight: 1, rows: 1, labelOverlaps: 0, labelWireOverlaps: 0 },
}, { layout: { diagnostics: {} } }, { opRequested: false, opHintsAvailable: false });
assert.equal(failed.electricalPass, false);
assert.ok(failed.electricalFailures.some((f) => f.startsWith("graph")));
assert.match(formatQuickTable([failed]), /FAIL\(graph\(1\)\)/);

// Regression snapshot freshness: same hashes = fresh, changed criteria/SHA = stale.
const summary = {
  schema: "placement-v3-benchmark-summary/v1",
  generatedAt: "2026-01-01T00:00:00.000Z",
  verdict: { status: "FAIL", p0Pass: true, p1Pass: false },
  provenance: {
    criteriaSha256: "c1", manifestSha256: "m1",
    repoInfo: { mmo: { sha: "a1", version: "2.3.0" }, netlistdraw: { sha: "n1", version: "0.2.3" } },
  },
};
const fresh = snapshotFreshness(summary, { criteriaSha256: "c1", manifestSha256: "m1", mmoSha: "a1", netlistdrawSha: "n1" });
assert.equal(fresh.status, "fresh");
const stale = snapshotFreshness(summary, { criteriaSha256: "c2", manifestSha256: "m1", mmoSha: "a2", netlistdrawSha: "n2" });
assert.equal(stale.status, "stale");
assert.equal(stale.reasons.length, 3);
const unknown = snapshotFreshness({}, { criteriaSha256: "c1", manifestSha256: "m1", mmoSha: null, netlistdrawSha: null });
assert.equal(unknown.status, "unknown");
const reg = formatRegressionTable([{
  id: "01-resistive-divider", universe: "historical",
  legacy: { length: 838, crossings: 0 }, v3: { length: 978, crossings: 0, rows: 3, width: 480, height: 630, labelOverlaps: 0, labelWireOverlaps: 0, wallMs: 1.75 },
}]);
assert.match(reg, /01-resistive-divider\s+hist\s+978\/838\s+0\/0\s+3\s+480x630/);
assert.match(reg, /N\/A \(not cached\)/);

console.log("quick selftest: 33 assertions passed");
