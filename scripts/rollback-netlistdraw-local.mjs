#!/usr/bin/env node
/**
 * Rollback the local NetlistDraw link in node_modules back to the published
 * packages pinned in package-lock.json. Does not touch source files,
 * package.json or package-lock.json. If the npm restore fails (for example an
 * offline machine with no npm cache), the previous local packages are
 * restored so the working checkout is not left broken.
 *
 *   node scripts/rollback-netlistdraw-local.mjs [--check]
 *
 * UI-only rollback needs no npm access: choose Layout shape -> Legacy
 * (previous), or remove VITE_MMO_DEFAULT_LAYOUT_SHAPE (or set it to `legacy`).
 * That omits placementVersion/layoutShape and runs the old semantic path again.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const repoRoot = path.resolve(import.meta.dirname, "..");
const checkOnly = process.argv.includes("--check");
const lock = JSON.parse(readFileSync(path.join(repoRoot, "package-lock.json"), "utf8"));
const targets = [
  { name: "netlistdraw", key: "node_modules/netlistdraw" },
  { name: "@netlistdraw/react", key: "node_modules/@netlistdraw/react" },
].map((pkg) => {
  const locked = lock.packages?.[pkg.key];
  if (!locked?.version) {
    console.error(`[netlistdraw-rollback] package-lock.json has no entry for ${pkg.key}.`);
    process.exit(1);
  }
  return {
    ...pkg,
    version: locked.version,
    target: path.join(repoRoot, ...pkg.key.split("/")),
  };
});

const describe = targets.map((t) => `${t.name}@${t.version}`).join(", ");
if (checkOnly) {
  console.log(`[netlistdraw-rollback] would restore published packages from package-lock.json: ${describe}`);
  console.log(`[netlistdraw-rollback] node_modules: ${targets.map((t) => path.relative(repoRoot, t.target)).join(", ")}`);
  process.exit(0);
}

const backupDir = path.join(repoRoot, "node_modules", ".netlistdraw-local-backup");
rmSync(backupDir, { recursive: true, force: true });
mkdirSync(backupDir, { recursive: true });
const backedUp = [];
for (const t of targets) {
  if (existsSync(t.target)) {
    const dest = path.join(backupDir, ...t.key.split("/"));
    mkdirSync(path.dirname(dest), { recursive: true });
    cpSync(t.target, dest, { recursive: true });
    backedUp.push({ ...t, backup: dest });
    rmSync(t.target, { recursive: true, force: true });
  }
}

console.log(`[netlistdraw-rollback] restoring published packages: ${describe}`);
const install = spawnSync(
  "npm",
  [
    "install",
    "--no-save",
    "--package-lock=false",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    "--prefer-offline",
    ...targets.map((t) => `${t.name}@${t.version}`),
  ],
  { cwd: repoRoot, stdio: "inherit", shell: process.platform === "win32" },
);

if (install.status !== 0) {
  console.error("[netlistdraw-rollback] npm restore failed; putting the previous local packages back.");
  for (const t of backedUp) {
    rmSync(t.target, { recursive: true, force: true });
    mkdirSync(path.dirname(t.target), { recursive: true });
    cpSync(t.backup, t.target, { recursive: true });
  }
  rmSync(backupDir, { recursive: true, force: true });
  console.error("[netlistdraw-rollback] To restore published packages offline, install them from an npm cache/registry and retry.");
  console.error("[netlistdraw-rollback] The checkout itself was not changed; `npm run netlistdraw:link` remains valid.");
  process.exit(install.status ?? 1);
}

rmSync(backupDir, { recursive: true, force: true });
for (const cache of [
  path.join(repoRoot, "frontend", "node_modules", ".vite"),
  path.join(repoRoot, "node_modules", ".vite"),
]) {
  if (existsSync(cache)) rmSync(cache, { recursive: true, force: true });
}
const marker = path.join(repoRoot, "frontend", "node_modules", ".netlistdraw-linked");
mkdirSync(path.dirname(marker), { recursive: true });
writeFileSync(marker, String(Date.now()));
console.log(`[netlistdraw-rollback] restored ${describe} from npm; local link removed.`);
console.log("[netlistdraw-rollback] Re-link local NetlistDraw later with `npm run netlistdraw:link`.");
