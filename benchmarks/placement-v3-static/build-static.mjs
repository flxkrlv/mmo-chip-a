#!/usr/bin/env node
/**
 * One-command clean-copy build for the placement v3 static gallery.
 *
 *   npm run benchmark:v3:build
 *
 * Steps:
 *   1. Check local npm dependencies (node_modules/tsx).
 *   2. Locate the NetlistDraw checkout (NETLISTDRAW_HOME or sibling).
 *   3. Build netlistdraw + @netlistdraw/react if their dist/ is missing, then
 *      link them locally into this checkout without touching package-lock.json.
 *   4. Check that manifest.json matches the shared demo registry.
 *   5. Generate the full static gallery (all 21 public demos + regression),
 *      verify it, and build the portable ZIP + unpacked verification copy.
 *
 * OP Off never requires ngspice / eecircuit-engine. If the optional OP runner
 * is unavailable, OP details are marked N/A and the gallery still builds.
 *
 * Missing dependencies are reported with the exact command to fix them and a
 * non-zero exit code. Extra arguments are passed to generate.ts (e.g.
 * `--demo-only` builds only the 21 demos).
 */
import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const log = (msg) => console.log(`[v3-build] ${msg}`);

function fail(message, hint) {
  console.error(`[v3-build] ERROR: ${message}`);
  if (hint) console.error(`[v3-build] FIX:   ${hint}`);
  process.exit(2);
}

function run(command, args, options = {}) {
  log(`> ${command} ${args.join(" ")}${options.cwd ? ` (in ${path.relative(repoRoot, options.cwd) || "."})` : ""}`);
  const needsShell = process.platform === "win32" && (command === "npm" || command === "npx");
  const result = spawnSync(command, args, {
    cwd: repoRoot,
    stdio: "inherit",
    shell: needsShell,
    ...options,
  });
  if (result.error) fail(`failed to start ${command}: ${result.error.message}`);
  if (result.status !== 0) {
    fail(`${command} ${args.join(" ")} exited with code ${result.status}`);
  }
}

// 1) Local dependencies ------------------------------------------------------
const tsxBin = path.join(repoRoot, "node_modules", "tsx");
if (!existsSync(tsxBin)) {
  fail(
    "local dependencies are missing (node_modules/tsx not found).",
    "run `npm install` in the mmo-chip-a repository root, then rerun `npm run benchmark:v3:build`.",
  );
}
if (!existsSync(path.join(repoRoot, "benchmarks", "placement-v3-static", "manifest.json"))) {
  fail(
    "benchmarks/placement-v3-static/manifest.json is missing.",
    "restore it from git or run `npm run benchmark:v3:manifest` after linking NetlistDraw.",
  );
}

// 2) NetlistDraw checkout ----------------------------------------------------
const candidates = [
  process.env.NETLISTDRAW_HOME,
  path.join(repoRoot, "..", "NetlistDraw"),
  path.join(repoRoot, "..", "netlistdraw"),
  path.join(repoRoot, "..", "..", "NetlistDraw"),
  path.join(repoRoot, "..", "..", "netlistdraw"),
  path.join(repoRoot, "_refs", "netlistdraw"),
].filter(Boolean);
const ndRoot = candidates.find((root) =>
  existsSync(path.join(root, "packages", "core", "src", "demoRegistry.ts")) &&
  existsSync(path.join(root, "examples")),
);
if (!ndRoot) {
  fail(
    "NetlistDraw checkout not found.",
    `set NETLISTDRAW_HOME to a NetlistDraw checkout (needs packages/core/src/demoRegistry.ts and examples/). Looked in: ${candidates.join(", ")}`,
  );
}
log(`NetlistDraw: ${ndRoot}`);

// 3) Build (if needed) + local link -----------------------------------------
const packages = [
  { workspace: "netlistdraw", dir: "core" },
  { workspace: "@netlistdraw/react", dir: "react" },
];
for (const pkg of packages) {
  const distIndex = path.join(ndRoot, "packages", pkg.dir, "dist", "index.js");
  if (!existsSync(distIndex)) {
    log(`${pkg.workspace} dist/ is missing; building it in NetlistDraw`);
    run("npm", ["run", "build", "-w", pkg.workspace], { cwd: ndRoot });
  }
}
run(process.execPath, [path.join(repoRoot, "scripts", "link-netlistdraw-local.mjs")]);

// 4) Manifest matches shared registry ---------------------------------------
run(process.execPath, [
  path.join(repoRoot, "node_modules", "tsx", "dist", "cli.mjs"),
  path.join(here, "manifest.ts"),
  "--check",
]);

// 5) Generate + verify + portable ZIP ---------------------------------------
const passThrough = process.argv.slice(2);
const generateArgs = [
  path.join(repoRoot, "node_modules", "tsx", "dist", "cli.mjs"),
  path.join(here, "generate.ts"),
  ...passThrough,
];
run(process.execPath, generateArgs);
run(process.execPath, [path.join(here, "verify.mjs")]);
run(process.execPath, [path.join(here, "package.mjs")]);

const distDir = path.join(here, "dist");
const zipPath = path.join(here, "placement-v3-static.zip");
log(`done: ${distDir}`);
log(`portable ZIP: ${zipPath} (${(statSync(zipPath).size / 1024 / 1024).toFixed(2)} MB)`);
log("Next: npm run benchmark:v3:qa   (browser QA, unpacks/moves the gallery and tests file:// + loopback)");
