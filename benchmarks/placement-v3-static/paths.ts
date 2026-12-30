import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const here = path.dirname(fileURLToPath(import.meta.url));
export const repoRoot = path.resolve(here, "..", "..");

export const distDir = path.join(here, "dist");
export const summaryPath = path.join(here, "summary.json");
export const manifestPath = path.join(here, "manifest.json");
export const zipPath = path.join(here, "placement-v3-static.zip");

/** Locate the local NetlistDraw checkout that owns examples/ and builds the package. */
export function netlistdrawRoot(): string {
  const candidates = [
    process.env.NETLISTDRAW_HOME,
    path.join(repoRoot, "..", "NetlistDraw"),
    path.join(repoRoot, "..", "netlistdraw"),
    path.join(repoRoot, "..", "..", "NetlistDraw"),
    path.join(repoRoot, "..", "..", "netlistdraw"),
    path.join(repoRoot, "_refs", "netlistdraw"),
  ].filter((value): value is string => Boolean(value));
  const found = candidates.find((root) =>
    existsSync(path.join(root, "packages", "core", "src", "demoRegistry.ts")) &&
    existsSync(path.join(root, "examples")),
  );
  if (!found) {
    throw new Error(
      "NetlistDraw checkout not found. Set NETLISTDRAW_HOME to a NetlistDraw checkout " +
      `containing packages/core/src/demoRegistry.ts and examples/. Looked in: ${candidates.join(", ")}`,
    );
  }
  return path.resolve(found);
}

export function requireDependencies(): { netlistdrawRoot: string; linkedPackage: string } {
  const root = netlistdrawRoot();
  const linkedMain = path.join(repoRoot, "node_modules", "netlistdraw", "package.json");
  if (!existsSync(linkedMain) || !existsSync(path.join(repoRoot, "node_modules", "netlistdraw", "dist", "index.js"))) {
    throw new Error(
      "Linked NetlistDraw package is missing (node_modules/netlistdraw). " +
      "Build NetlistDraw (`npm run build:core && npm run build:react` in NetlistDraw) " +
      "and run `npm run netlistdraw:link` in mmo-chip-a.",
    );
  }
  const linkedPackage = path.join(repoRoot, "node_modules", "netlistdraw");
  const distTsx = path.join(repoRoot, "node_modules", "tsx");
  if (!existsSync(distTsx)) {
    throw new Error("tsx is missing (node_modules/tsx). Run `npm install` at the mmo-chip-a repository root.");
  }
  return { netlistdrawRoot: root, linkedPackage };
}

export function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, "")) as T;
}

export function git(args: string[], cwd: string): string | null {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

export function repoInfo(): Record<string, unknown> {
  let root = repoRoot;
  try { root = netlistdrawRoot(); } catch { /* reported later when required */ }
  const pkg = readJson<{ version?: string }>(path.join(repoRoot, "package.json"));
  const ndPkg = readJson<{ version?: string }>(path.join(repoRoot, "node_modules", "netlistdraw", "package.json"));
  return {
    platform: process.platform,
    node: process.version,
    generatedAt: new Date().toISOString(),
    mmo: {
      sha: git(["rev-parse", "HEAD"], repoRoot),
      branch: git(["rev-parse", "--abbrev-ref", "HEAD"], repoRoot),
      dirty: (git(["status", "--porcelain"], repoRoot) ?? "").length > 0,
      version: pkg.version ?? null,
    },
    netlistdraw: {
      sha: git(["rev-parse", "HEAD"], root),
      branch: git(["rev-parse", "--abbrev-ref", "HEAD"], root),
      dirty: (git(["status", "--porcelain"], root) ?? "").length > 0,
      version: ndPkg.version ?? null,
      linkedPath: "node_modules/netlistdraw",
    },
  };
}
