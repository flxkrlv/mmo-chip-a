#!/usr/bin/env node
/**
 * Link locally built NetlistDraw packages into this checkout's node_modules
 * without publishing or changing package-lock.json. The copy is byte-for-byte
 * reproducible from the sibling checkout (or NETLISTDRAW_HOME).
 *
 *   node scripts/link-netlistdraw-local.mjs [--build]
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const repoRoot = path.resolve(import.meta.dirname, "..");
const candidates = [
  process.env.NETLISTDRAW_HOME,
  path.join(repoRoot, "..", "NetlistDraw"),
  path.join(repoRoot, "..", "netlistdraw"),
  path.join(repoRoot, "..", "..", "NetlistDraw"),
  path.join(repoRoot, "..", "..", "netlistdraw"),
  path.join(repoRoot, "_refs", "netlistdraw"),
].filter(Boolean);

const source = candidates.find((root) =>
  existsSync(path.join(root, "packages", "core", "src")) &&
  existsSync(path.join(root, "packages", "react", "src")),
);

if (!source) {
  console.error("NetlistDraw checkout not found.");
  console.error(`Looked in: ${candidates.join(", ")}`);
  console.error("Set NETLISTDRAW_HOME to a local NetlistDraw checkout.");
  process.exit(1);
}

if (process.argv.includes("--build")) {
  for (const workspace of ["netlistdraw", "@netlistdraw/react"]) {
    console.log(`> npm run build -w ${workspace}`);
    const run = spawnSync("npm", ["run", "build", "-w", workspace], {
      cwd: source,
      stdio: "inherit",
      shell: true,
    });
    if (run.status !== 0) process.exit(run.status ?? 1);
  }
}

const packages = [
  {
    workspace: "core",
    name: "netlistdraw",
    target: path.join(repoRoot, "node_modules", "netlistdraw"),
  },
  {
    workspace: "react",
    name: "@netlistdraw/react",
    target: path.join(repoRoot, "node_modules", "@netlistdraw", "react"),
  },
];

for (const pkg of packages) {
  const sourcePkg = path.join(source, "packages", pkg.workspace);
  const dist = path.join(sourcePkg, "dist");
  if (!existsSync(path.join(dist, "index.js")) || !existsSync(path.join(dist, "index.d.ts"))) {
    console.error(`${pkg.name} is not built (${path.relative(repoRoot, dist)} missing).`);
    console.error("Run with --build or build the checkout first.");
    process.exit(1);
  }
  const manifest = JSON.parse(readFileSync(path.join(sourcePkg, "package.json"), "utf8"));
  if (manifest.name !== pkg.name) {
    console.error(`Unexpected package name in ${sourcePkg}: ${manifest.name}`);
    process.exit(1);
  }

  mkdirSync(pkg.target, { recursive: true });
  rmSync(path.join(pkg.target, "dist"), { recursive: true, force: true });
  cpSync(dist, path.join(pkg.target, "dist"), { recursive: true });
  for (const file of ["package.json", "LICENSE", "NOTICE.md", "README.md", "THIRD_PARTY.md"]) {
    const from = path.join(sourcePkg, file);
    if (existsSync(from)) cpSync(from, path.join(pkg.target, file));
  }
  console.log(`linked ${manifest.name}@${manifest.version} -> node_modules/${pkg.name}`);
}

// Vite's optimized dependency cache lives in the workspace that serves the app
// (frontend/), while older docs/scripts referred to the root node_modules/.vite.
// Drop both so a relinked build is never shadowed by a stale prebundle.
const viteCaches = [
  path.join(repoRoot, "frontend", "node_modules", ".vite"),
  path.join(repoRoot, "node_modules", ".vite"),
];
for (const cacheDir of viteCaches) {
  if (existsSync(cacheDir)) {
    rmSync(cacheDir, { recursive: true, force: true });
    console.log(`cleared ${path.relative(repoRoot, cacheDir)}`);
  }
}

console.log(`source: ${path.relative(repoRoot, source) || "."}`);
const marker = path.join(repoRoot, "frontend", "node_modules", ".netlistdraw-linked");
mkdirSync(path.dirname(marker), { recursive: true });
writeFileSync(marker, String(Date.now()));
console.log("Notified Vite to reload the locally built packages.");
