/**
 * Build the committed Gate A demo manifest from the shared NetlistDraw demo
 * registry (packages/core/src/demoRegistry.ts) and the exact input bytes.
 *
 *   npx tsx benchmarks/placement-v3-static/manifest.ts
 *   npx tsx benchmarks/placement-v3-static/manifest.ts --check
 */
import { createHash } from "node:crypto";
import { readDemoBytes } from "./demoBytes.mjs";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DEMO_EXAMPLES, loadCircuit } from "netlistdraw";
import { manifestPath, netlistdrawRoot, requireDependencies } from "./paths";

export interface DemoManifestEntry {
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
  hierarchy: {
    mode: "preserved-blocks" | "flat";
    blocks: number;
    blockModules: string[];
    flattened: boolean;
  };
  components: number;
  devices: number;
  nets: number;
  ports: number;
  provenance: string;
  license: string;
}

export function buildManifest(): { schema: string; count: number; examples: DemoManifestEntry[] } {
  const ndRoot = netlistdrawRoot();
  const examples: DemoManifestEntry[] = DEMO_EXAMPLES.map((demo) => {
    let bytes: Buffer;
    if (demo.inlineSource !== undefined) {
      bytes = Buffer.from(demo.inlineSource, "utf8");
    } else {
      if (demo.source.startsWith("/") || demo.source.includes("..")) {
        throw new Error(`Unsafe demo source path: ${demo.source}`);
      }
      const file = path.join(ndRoot, demo.source);
      if (!existsSync(file)) throw new Error(`Demo source missing: ${demo.source}`);
      bytes = readDemoBytes(file, demo.id);
    }
    const text = bytes.toString("utf8");
    const circuit = loadCircuit(text);
    const blockModules = [...circuit.blockModules.values()].sort();
    return {
      id: demo.id,
      displayName: demo.displayName,
      order: demo.order,
      source: demo.source,
      inline: demo.origin === "builtin",
      sha256: createHash("sha256").update(bytes).digest("hex"),
      bytes: bytes.length,
      format: demo.format,
      top: circuit.moduleName,
      subckt: circuit.moduleName,
      hierarchy: {
        mode: circuit.blocks.length > 0 ? "preserved-blocks" : "flat",
        blocks: circuit.blocks.length,
        blockModules,
        flattened: circuit.flattened,
      },
      components: circuit.devices.length,
      devices: circuit.devices.length,
      nets: circuit.nets.length,
      ports: circuit.ports.length,
      provenance: demo.provenance,
      license: demo.license,
    };
  });
  return { schema: "placement-v3-demo-manifest/v1", count: examples.length, examples };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    requireDependencies();
    const manifest = buildManifest();
    const text = JSON.stringify(manifest, null, 2) + "\n";
    if (process.argv.includes("--check")) {
      if (!existsSync(manifestPath)) {
        console.error(`Manifest missing: ${manifestPath}. Run npm run benchmark:v3:manifest.`);
        process.exit(1);
      }
      // Normalize BOM and CRLF so a clean Windows checkout with autocrlf still
      // matches the LF manifest generated on any platform.
      const existing = readFileSync(manifestPath, "utf8")
        .replace(/^\uFEFF/, "")
        .replace(/\r\n/g, "\n");
      if (existing !== text) {
        console.error("manifest.json is out of date with the shared demo registry or input bytes.");
        process.exit(1);
      }
      console.log(`manifest ok: ${manifest.count} demos match registry, inputs and SHA-256`);
    } else {
      writeFileSync(manifestPath, text, "utf8");
      console.log(`wrote ${manifestPath} (${manifest.count} demos)`);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
