/**
 * Fresh-process determinism worker for Gate 6.
 *
 * Reads a JSON request file, runs layoutCircuit + buildScene for each entry
 * with the exact same public options as the in-process benchmark, and writes
 * normalized geometry fingerprints to the response file. No timings or
 * random data are written to the fingerprints.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { buildScene, layoutCircuit, loadCircuit, type LayoutOptions } from "netlistdraw";
import { geometryFingerprint } from "./independent";

interface WorkerRequest {
  requests: Array<{
    id: string;
    netlistText: string;
    options: LayoutOptions;
  }>;
}

const requestPath = process.argv[2];
const responsePath = process.argv[3];
if (!requestPath || !responsePath) {
  console.error("usage: fingerprint-worker.ts <request.json> <response.json>");
  process.exit(2);
}

const request = JSON.parse(readFileSync(requestPath, "utf8")) as WorkerRequest;
const results: Record<string, string> = {};
for (const item of request.requests) {
  const circuit = loadCircuit(item.netlistText);
  const layout = await layoutCircuit(circuit, item.options);
  const scene = buildScene(circuit, layout);
  results[item.id] = geometryFingerprint(scene);
}
writeFileSync(responsePath, JSON.stringify({ results }), "utf8");
