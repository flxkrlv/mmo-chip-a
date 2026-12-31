import { createHash } from "node:crypto";
import { readDemoBytes } from "../../../../benchmarks/placement-v3-static/demoBytes.mjs";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  DEMO_EXAMPLES,
  STARTER_DEMO_SOURCE,
  demoDefinitionById,
  demoDefinitionByName,
  demoDisplayNames,
  isBuiltinDemo,
  loadCircuit,
} from "netlistdraw";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..", "..", "..");
const benchmarkDir = path.join(repoRoot, "benchmarks", "placement-v3-static");
const manifestPath = path.join(benchmarkDir, "manifest.json");
const distDir = path.join(benchmarkDir, "dist");

interface ManifestEntry {
  id: string;
  displayName: string;
  order: number;
  source: string;
  inline: boolean;
  sha256: string;
  bytes: number;
  format: string;
  top: string;
  subckt: string;
  hierarchy: { mode: string; blocks: number; blockModules: string[]; flattened: boolean };
  components: number;
  devices: number;
  nets: number;
  ports: number;
  provenance: string;
  license: string;
}
interface Manifest {
  schema: string;
  count: number;
  examples: ManifestEntry[];
}

const sha256 = (buf: Buffer) => createHash("sha256").update(buf).digest("hex");
const fileId = (id: string) =>
  String(id).trim().replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 120) || "item";
const sourceFileName = (id: string, source: string) => {
  const ext = path.extname(source.split("?")[0]).replace(/^\./, "") || "txt";
  return `${fileId(id)}.${ext.replace(/[^a-zA-Z0-9]+/g, "") || "txt"}`;
};

function netlistdrawRoot(): string | null {
  const candidates = [
    process.env.NETLISTDRAW_HOME,
    path.join(repoRoot, "..", "NetlistDraw"),
    path.join(repoRoot, "..", "netlistdraw"),
    path.join(repoRoot, "..", "..", "NetlistDraw"),
  ].filter((v): v is string => Boolean(v));
  return (
    candidates.find(
      (root) =>
        existsSync(path.join(root, "packages", "core", "src", "demoRegistry.ts")) &&
        existsSync(path.join(root, "examples")),
    ) ?? null
  );
}

function readManifest(): Manifest {
  expect(existsSync(manifestPath), `missing committed manifest: ${manifestPath}`).toBe(true);
  return JSON.parse(readFileSync(manifestPath, "utf8").replace(/^\uFEFF/, "")) as Manifest;
}

function sourceBytes(demo: (typeof DEMO_EXAMPLES)[number]): Buffer {
  if (demo.inlineSource !== undefined) return Buffer.from(demo.inlineSource, "utf8");
  const root = netlistdrawRoot();
  if (!root) {
    throw new Error(
      `NetlistDraw checkout not found; set NETLISTDRAW_HOME to compare file-backed demo inputs for ${demo.id} (${demo.source}).`,
    );
  }
  return readDemoBytes(path.join(root, demo.source), demo.id);
}

describe("Gate A shared demo registry and static gallery manifest", () => {
  it("registry is the single consistent source for the 21 public demos", () => {
    expect(DEMO_EXAMPLES.length).toBeGreaterThanOrEqual(21);
    expect(DEMO_EXAMPLES[0].id).toBe("cmos-inverter");
    expect(DEMO_EXAMPLES[0].displayName).toBe("CMOS inverter");
    expect(DEMO_EXAMPLES[0].inlineSource).toBe(STARTER_DEMO_SOURCE);
    expect(DEMO_EXAMPLES[1].inlineSource).toContain("* NMOS current mirror");
    const ids = DEMO_EXAMPLES.map((d) => d.id);
    const names = DEMO_EXAMPLES.map((d) => d.displayName);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(names).size).toBe(names.length);
    expect(DEMO_EXAMPLES.map((d) => d.order)).toEqual(
      Array.from({ length: DEMO_EXAMPLES.length }, (_, i) => i + 1),
    );
    expect(demoDisplayNames()).toEqual(names);
    for (const demo of DEMO_EXAMPLES) {
      expect(demoDefinitionByName(demo.displayName)?.id).toBe(demo.id);
      expect(demoDefinitionById(demo.id)?.displayName).toBe(demo.displayName);
      expect(demo.provenance.length).toBeGreaterThan(0);
      expect(demo.license.length).toBeGreaterThan(0);
      expect(isBuiltinDemo(demo)).toBe(demo.origin === "builtin");
      if (demo.origin === "builtin") {
        expect(demo.source).toBe(`builtin:${demo.id}`);
        expect(demo.inlineSource).toBeTruthy();
      } else {
        expect(demo.inlineSource).toBeUndefined();
        expect(demo.source).toMatch(/^examples\//);
      }
    }
    expect(DEMO_EXAMPLES.filter((d) => d.format === "spectre").length).toBe(9);
    expect(DEMO_EXAMPLES.filter((d) => d.origin === "amschem").length).toBe(9);
  });

  it("published NetlistDraw web demo menu consumes the shared registry instead of a second copy", () => {
    const root = netlistdrawRoot();
    if (!root) {
      // The registry export itself was checked above; the sibling checkout is
      // needed only for the source-level assertion, so fail clearly rather than skip.
      throw new Error("NetlistDraw checkout not found; cannot check apps/web wiring (set NETLISTDRAW_HOME).");
    }
    const app = readFileSync(path.join(root, "apps", "web", "src", "App.tsx"), "utf8");
    const bridge = readFileSync(path.join(root, "apps", "web", "src", "demoSources.ts"), "utf8");
    expect(app).toMatch(/from\s+"netlistdraw"/);
    expect(app).toContain("DEMO_EXAMPLES");
    expect(app).toContain("DEMO_SOURCES");
    expect(app).not.toMatch(/const\s+EXAMPLES\s*[:=]/);
    expect(app).not.toContain("?raw");
    expect(bridge).toContain("DEMO_EXAMPLES");
    expect(bridge).toContain("import.meta.glob");
    expect(bridge).toContain("query: \"?raw\"");
    expect(app).toContain("<option value=\"custom\">Custom</option>");
    expect(app).toContain("DEMO_EXAMPLES.map((demo)");
  });

  it("committed manifest matches exact registry names, order, inputs and SHA-256", () => {
    const manifest = readManifest();
    expect(manifest.schema).toBe("placement-v3-demo-manifest/v1");
    expect(manifest.count).toBeGreaterThanOrEqual(21);
    expect(manifest.examples.length).toBe(manifest.count);
    expect(manifest.examples.length).toBe(DEMO_EXAMPLES.length);
    expect(manifest.examples.map((e) => e.id)).toEqual(DEMO_EXAMPLES.map((d) => d.id));
    expect(manifest.examples.map((e) => e.displayName)).toEqual(DEMO_EXAMPLES.map((d) => d.displayName));
    expect(manifest.examples.map((e) => e.order)).toEqual(DEMO_EXAMPLES.map((d) => d.order));
    expect(manifest.examples.map((e) => e.source)).toEqual(DEMO_EXAMPLES.map((d) => d.source));
    for (let i = 0; i < DEMO_EXAMPLES.length; i++) {
      const demo = DEMO_EXAMPLES[i];
      const entry = manifest.examples[i];
      const bytes = sourceBytes(demo);
      expect(entry.sha256, `sha256 ${demo.id}`).toBe(sha256(bytes));
      expect(entry.bytes, `bytes ${demo.id}`).toBe(bytes.length);
      expect(entry.format).toBe(demo.format);
      expect(entry.inline).toBe(demo.origin === "builtin");
      expect(entry.top.length).toBeGreaterThan(0);
      expect(entry.subckt).toBe(entry.top);
      expect(entry.provenance).toBe(demo.provenance);
      expect(entry.license).toBe(demo.license);
      if (demo.format === "spectre") expect(entry.license).toContain("AMSchem");
    }
  });

  it("manifest structural metadata matches parsed NetlistDraw circuits", () => {
    const manifest = readManifest();
    for (const entry of manifest.examples) {
      const demo = demoDefinitionById(entry.id);
      expect(demo, entry.id).toBeTruthy();
      const circuit = loadCircuit(sourceBytes(demo!).toString("utf8"));
      expect(entry.components, `${entry.id} components`).toBe(circuit.devices.length);
      expect(entry.devices).toBe(circuit.devices.length);
      expect(entry.nets).toBe(circuit.nets.length);
      expect(entry.ports).toBe(circuit.ports.length);
      expect(entry.top).toBe(circuit.moduleName);
      expect(entry.hierarchy.blocks).toBe(circuit.blocks.length);
      expect(entry.hierarchy.mode).toBe(circuit.blocks.length > 0 ? "preserved-blocks" : "flat");
      expect(entry.hierarchy.blockModules).toEqual([...circuit.blockModules.values()].sort());
      expect(entry.hierarchy.flattened).toBe(Boolean(circuit.flattened));
    }
  });

  it("generated gallery contains a page and SVG for every successful mode of every manifest entry", () => {
    const manifest = readManifest();
    const generationPath = path.join(distDir, "generation.json");
    if (!existsSync(generationPath)) {
      // The heavy dist/ folder is intentionally outside git (see .gitignore);
      // `npm run benchmark:v3:verify` performs the same completeness check on a
      // generated gallery in any clean copy. Manifest/input checks above always run.
      expect(existsSync(manifestPath)).toBe(true);
      return;
    }
    const generation = JSON.parse(readFileSync(generationPath, "utf8")) as {
      generationMode: string;
      counts: { demos: number; historical: number; fixtures: number; detailPages: number };
      detailIds: string[];
      mainFailures: string[];
    };
    expect(generation.mainFailures, `main failures: ${generation.mainFailures.join(" | ")}`).toEqual([]);
    expect(generation.counts.demos).toBeGreaterThanOrEqual(manifest.count);
    const index = readFileSync(path.join(distDir, "index.html"), "utf8");
    expect(/<script\b/i.test(index), "index contains script tag").toBe(false);
    expect(/(?:href|src)\s*=\s*["']https?:\/\//i.test(index), "index links to external resource").toBe(false);
    const detailIdsOnDisk = new Set<string>();
    for (const entry of manifest.examples) {
      const fid = fileId(entry.id);
      for (const rel of [`pages/${fid}.html`, `wide/${fid}.html`, `details/${fid}.html`, `json/${fid}.json`, `manifest.json`]) {
        expect(existsSync(path.join(distDir, rel)), `missing ${rel} for ${entry.id}`).toBe(true);
      }
      const sourceName = entry.inline
        ? sourceFileName(entry.id, `${entry.id}.${entry.format === "spectre" ? "scs" : "sp"}`)
        : sourceFileName(entry.id, entry.source);
      const sourceFile = path.join(distDir, "sources", sourceName);
      expect(existsSync(sourceFile), `missing source copy for ${entry.id}`).toBe(true);
      expect(sha256(readFileSync(sourceFile)), `source copy hash ${entry.id}`).toBe(entry.sha256);
      expect(index).toContain(`id="demo-${fid}"`);
      expect(index).toContain(`pages/${fid}.html`);
      expect(index).toContain(`details/${fid}.html`);
      const item = JSON.parse(readFileSync(path.join(distDir, "json", `${fid}.json`), "utf8")) as {
        id: string;
        main: Record<string, { status: string; svgPath?: string }>;
        auto?: { status: string; svgPath?: string };
        details?: Record<string, any>;
      };
      expect(item.id).toBe(entry.id);
      for (const modeId of ["legacy", "v2-analog", "v3-analog"]) {
        const mode = item.main[modeId];
        expect(mode, `${entry.id} ${modeId}`).toBeTruthy();
        expect(mode.status, `${entry.id} ${modeId}`).toBe("ok");
        expect(mode.svgPath, `${entry.id} ${modeId}`).toBeTruthy();
        const svgFile = path.join(distDir, mode.svgPath!);
        expect(existsSync(svgFile), `missing SVG ${mode.svgPath}`).toBe(true);
        const svg = readFileSync(svgFile, "utf8");
        expect(svg).toContain("<svg");
        expect(svg).toMatch(/viewBox="[^"]+"/);
        expect(svg).not.toMatch(/NaN|Infinity|<image|<canvas/);
      }
      expect(item.auto?.status).toBe("ok");
      expect(item.auto?.svgPath && existsSync(path.join(distDir, item.auto.svgPath))).toBe(true);
      expect(item.details).toBeTruthy();
      // All successful detail modes must have real SVG files.
      const detailModes: Array<[string, { status: string; svgPath?: string; reason?: string } | undefined]> = [];
      for (const group of ["shapes", "rails"] as const) {
        for (const [k, m] of Object.entries(item.details![group] ?? {})) detailModes.push([`${group}.${k}`, m as any]);
      }
      for (const [k, m] of Object.entries(item.details!.op?.modes ?? {})) detailModes.push([`op.${k}`, m as any]);
      for (const [label, mode] of detailModes) {
        if (!mode) continue;
        if (mode.status === "ok") {
          expect(mode.svgPath, `${entry.id} ${label} svgPath`).toBeTruthy();
          expect(existsSync(path.join(distDir, mode.svgPath!)), `${entry.id} ${label} svg`).toBe(true);
        } else {
          expect(mode.reason, `${entry.id} ${label} unfinished non-ok mode needs a reason`).toBeTruthy();
        }
      }
      const detailHtml = readFileSync(path.join(distDir, "details", `${fid}.html`), "utf8");
      expect(detailHtml).toContain("v3 Analog");
      expect(detailHtml).toContain("v3 Compact");
      expect(detailHtml).toContain("v3 Wide");
      expect(detailHtml).toContain("Global");
      expect(detailHtml).toContain("Distributed");
      expect(detailHtml).toContain("Auto");
      expect(detailHtml).toContain("OP Off");
      expect(detailHtml).toContain("Soft");
      expect(detailHtml).toContain("Strict");
      detailIdsOnDisk.add(entry.id);
    }
    if (generation.generationMode !== "demo-only") {
      expect(generation.counts.historical).toBe(18);
      expect(generation.counts.fixtures).toBe(28);
      for (const prefix of ["p12-", "p15-", "p17-", "p19-", "p23-", "p26-"]) {
        const id = generation.detailIds.find((d) => d.startsWith(prefix));
        expect(id, `mandatory detail ${prefix}`).toBeTruthy();
        expect(existsSync(path.join(distDir, "details", `${fileId(id!)}.html`))).toBe(true);
        expect(index).toContain(`details/${fileId(id!)}.html`);
        detailIdsOnDisk.add(id!);
      }
    }
    for (const id of generation.detailIds) {
      expect(existsSync(path.join(distDir, "details", `${fileId(id)}.html`)), `detail page ${id}`).toBe(true);
    }
  });
});
