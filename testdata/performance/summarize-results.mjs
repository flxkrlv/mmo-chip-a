// Aggregate a run-bench results.json into per-fixture × scenario medians.
//
//   node testdata/performance/summarize-results.mjs [resultsDirOrFile]
//
// Defaults to the newest testdata/performance/.out/results/<tag>/results.json.
// Writes summary.json beside it and prints compact markdown tables.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RESULTS_ROOT = path.join(HERE, ".out", "results");
const arg = process.argv[2];
let file = arg;
if (!file) {
  const dirs = fs
    .readdirSync(RESULTS_ROOT, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => ({ name: d.name, mtime: fs.statSync(path.join(RESULTS_ROOT, d.name, "results.json")).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  if (!dirs.length) throw new Error("no results directories under .out/results");
  file = path.join(RESULTS_ROOT, dirs[0].name, "results.json");
}
if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, "results.json");
const doc = JSON.parse(fs.readFileSync(file, "utf8"));

const median = (arr) => {
  const v = arr.filter((x) => typeof x === "number" && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};
const round = (v, d = 1) => (v == null ? null : Number(v.toFixed(d)));

function scenarioView(records) {
  const real = records.filter((r) => !r.skipped);
  if (!real.length) return null;
  const pickClient = (r) => (r.scenario === "ws-sync-two-client" ? r.clientA : r);
  const clientA = real.map(pickClient).filter(Boolean);
  const frames = clientA.map((r) => r.page?.frames ?? {});
  const page = clientA.map((r) => r.page ?? {});
  const network = clientA.map((r) => r.network ?? {});
  const api = clientA.flatMap((r) => r.network?.apiRequests ?? []);
  const proc = real.map((r) => r.processes ?? r.clientA?.processes ?? null).filter(Boolean);
  const longTasks = page.map((p) => p.longTasks ?? []);
  const heap = clientA.map((r) => r.heapAfter?.usedSize ?? null).filter((v) => v != null);
  return {
    runs: real.length,
    skipped: records.filter((r) => r.skipped).map((r) => r.skipped)[0] ?? null,
    actionLatencyMs: round(median(clientA.map((r) => r.actionLatencyMs)), 1),
    fpsAvg: round(median(frames.map((f) => f.fpsAvg)), 1),
    frameMedianMs: round(median(frames.map((f) => f.intervalMedianMs)), 2),
    frameP95Ms: round(median(frames.map((f) => f.intervalP95Ms)), 2),
    frameP99Ms: round(median(frames.map((f) => f.intervalP99Ms)), 2),
    maxGapMs: round(median(frames.map((f) => f.maxGapMs)), 1),
    longTasksRuns: longTasks.filter((l) => l.length > 0).length,
    longTasksTotal: longTasks.reduce((s, l) => s + l.length, 0),
    longTasksMaxMs: round(
      median(longTasks.map((l) => (l.length ? Math.max(...l.map((e) => e.dur)) : 0))),
      1
    ),
    requests: round(median(network.map((n) => n.count)), 0),
    requestBytes: round(median(network.map((n) => n.bytes)), 0),
    encodedBytes: round(median(network.map((n) => n.encodedBytes)), 0),
    cacheHits: round(median(network.map((n) => n.cacheHits)), 0),
    cacheHitRatePct: (() => {
      const req = median(network.map((n) => n.count));
      const hits = median(network.map((n) => n.cacheHits));
      return req ? round((hits / req) * 100, 1) : null;
    })(),
    tileRequests: round(median(network.map((n) => n.tileRequests)), 0),
    tileBytes: round(median(network.map((n) => n.tileBytes)), 0),
    tileCacheHits: round(median(network.map((n) => n.tileCacheHits)), 0),
    tileServerLoads: round(
      median(network.map((n) => (n.tileRequests ?? 0) - (n.tileCacheHits ?? 0))),
      0
    ),
    apiCalls: median(network.map((n) => (n.apiRequests ?? []).length)),
    apiMaxMs: api.length ? round(Math.max(...api.map((a) => a.durationMs ?? 0)), 1) : null,
    apiMedianMs: api.length ? round(median(api.map((a) => a.durationMs)), 1) : null,
    jsHeapMedianMB: heap.length ? round(median(heap) / (1024 * 1024), 2) : null,
    jsHeapMaxMB: heap.length ? round(Math.max(...heap) / (1024 * 1024), 2) : null,
    procPeakWorkingSetMB: proc.length
      ? round(Math.max(...proc.map((p) => p.peakWorkingSetBytes ?? 0)) / (1024 * 1024), 1)
      : null,
    procCpuPctApprox: proc.length ? round(median(proc.map((p) => p.cpuPercentApprox)), 1) : null,
    ...(records.some((r) => r.broadcastSeen !== undefined)
      ? { broadcastSeenRuns: records.filter((r) => r.broadcastSeen).length }
      : {})
  };
}

const fixtures = [...new Set(doc.results.map((r) => r.fixture))];
const scenarios = [...new Set(doc.results.map((r) => r.scenario))];
const summary = { meta: doc.meta, generatedAt: new Date().toISOString(), source: file, fixtures: {} };
for (const slug of fixtures) {
  summary.fixtures[slug] = {};
  for (const scenario of scenarios) {
    const recs = doc.results.filter((r) => r.fixture === slug && r.scenario === scenario);
    if (!recs.length) continue;
    summary.fixtures[slug][scenario] = scenarioView(recs);
  }
}
const outFile = path.join(path.dirname(file), "summary.json");
fs.writeFileSync(outFile, JSON.stringify(summary, null, 2));
console.log(`wrote ${outFile}`);

for (const slug of fixtures) {
  console.log(`\n## ${slug}\n`);
  console.log(
    "| scenario | runs | latency ms | fps | med ms | p95 ms | p99 ms | longtasks (max ms) | reqs | cache % | tiles (server loads) | heap MB | proc WS MB | CPU % |"
  );
  console.log("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
  for (const scenario of scenarios) {
    const v = summary.fixtures[slug][scenario];
    if (!v) continue;
    if (v.skipped) {
      console.log(`| ${scenario} | 0 | N/A (${v.skipped}) | | | | | | | | | | | |`);
      continue;
    }
    console.log(
      `| ${scenario} | ${v.runs} | ${v.actionLatencyMs} | ${v.fpsAvg} | ${v.frameMedianMs} | ${v.frameP95Ms} | ${v.frameP99Ms} | ${v.longTasksTotal} (${v.longTasksMaxMs}) | ${v.requests} | ${v.cacheHitRatePct} | ${v.tileRequests} (${v.tileServerLoads}) | ${v.jsHeapMedianMB} | ${v.procPeakWorkingSetMB} | ${v.procCpuPctApprox} |`
    );
  }
}
