#!/usr/bin/env node
/**
 * fetch-node-runtime.mjs — bundle the pinned Node.js LTS runtime for Tauri.
 *
 * Tauri has no Electron-style "run the app binary as Node": the Node backend
 * is spawned as `node --import tsx <appRoot>/backend/dist/index.js`, so the
 * installer must ship its own Node binary. This script downloads the official
 * Node.js release for the host platform, verifies the pinned SHA-256, and
 * places only the runtime pieces into the staged resources:
 *
 *   Windows: resources/runtime/node.exe   + LICENSE
 *   Linux:   resources/runtime/bin/node   + LICENSE  (mode 0755)
 *
 * Pinned version: Node.js 24.24.0 LTS ("Krypton"). Downloads are cached under
 * desktop-tauri/.node-cache/ (gitignored) and re-verified on every run.
 *
 * Usage: node scripts/fetch-node-runtime.mjs [--force]
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const runtimeRoot = path.join(repoRoot, "desktop-tauri", "build", "staging", "resources", "runtime");
const cacheDir = path.join(repoRoot, "desktop-tauri", ".node-cache");
const force = process.argv.includes("--force");

export const NODE_VERSION = "24.24.0";

/** Official release archives with pinned SHA-256 (nodejs.org/dist/<version>/). */
const ARTIFACTS = {
  "win32-x64": {
    file: `node-v${NODE_VERSION}-win-x64.zip`,
    sha256: "97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc",
    fallback: null
  },
  "linux-x64": {
    file: `node-v${NODE_VERSION}-linux-x64.tar.xz`,
    sha256: "e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17",
    fallback: {
      file: `node-v${NODE_VERSION}-linux-x64.tar.gz`,
      sha256: "dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937"
    }
  }
};

const key = `${process.platform}-${process.arch}`;
const primary = ARTIFACTS[key];
if (!primary) {
  console.error(
    `node-runtime: no pinned Node ${NODE_VERSION} artifact for ${key} ` +
      "(supported: win32-x64, linux-x64). Add the release URL + SHA-256 to ARTIFACTS."
  );
  process.exit(1);
}

function sha256File(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

async function download(url, destination) {
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok || !response.body) throw new Error(`HTTP ${response.status} for ${url}`);
  const temp = `${destination}.part`;
  await new Promise((resolve, reject) => {
    const out = createWriteStream(temp);
    Readable.fromWeb(response.body).pipe(out);
    out.on("finish", resolve);
    out.on("error", reject);
  });
  renameSync(temp, destination);
}

async function ensureArchive(artifact) {
  mkdirSync(cacheDir, { recursive: true });
  const cached = path.join(cacheDir, artifact.file);
  if (!force && existsSync(cached) && sha256File(cached) === artifact.sha256) {
    console.log(`node-runtime: cache hit ${artifact.file}`);
    return cached;
  }
  const url = `https://nodejs.org/dist/v${NODE_VERSION}/${artifact.file}`;
  let lastError = null;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      console.log(`node-runtime: downloading ${url} (attempt ${attempt})`);
      await download(url, cached);
      const digest = sha256File(cached);
      if (digest !== artifact.sha256) {
        throw new Error(`SHA-256 mismatch: expected ${artifact.sha256}, got ${digest}`);
      }
      console.log(`node-runtime: verified ${artifact.file}`);
      return cached;
    } catch (error) {
      lastError = error;
      rmSync(cached, { force: true });
      rmSync(`${cached}.part`, { force: true });
    }
  }
  throw new Error(`download failed for ${url}: ${lastError?.message ?? "unknown error"}`);
}

function extract(archive, workDir, tarFlags) {
  mkdirSync(workDir, { recursive: true });
  execFileSync("tar", [tarFlags, archive, "-C", workDir], { stdio: "inherit", maxBuffer: 64e6 });
}

const isWindows = process.platform === "win32";
const baseName = `node-v${NODE_VERSION}-${isWindows ? "win" : "linux"}-${process.arch}`;
const workDir = path.join(cacheDir, `work-${process.pid}`);

let archive = await ensureArchive(primary);
let extracted = null;
try {
  rmSync(workDir, { recursive: true, force: true });
  try {
    extract(archive, workDir, isWindows ? "-xf" : "-xJf");
    extracted = workDir;
  } catch (error) {
    if (!primary.fallback) throw error;
    console.warn(`node-runtime: tar.xz extraction failed (${error.message}); trying tar.gz`);
    archive = await ensureArchive(primary.fallback);
    rmSync(workDir, { recursive: true, force: true });
    extract(archive, workDir, "-xzf");
    extracted = workDir;
  }

  const releaseDir = path.join(extracted, baseName);
  const license = path.join(releaseDir, "LICENSE");
  if (!existsSync(license)) throw new Error(`LICENSE missing from ${archive}`);

  rmSync(runtimeRoot, { recursive: true, force: true });
  mkdirSync(runtimeRoot, { recursive: true });
  copyFileSync(license, path.join(runtimeRoot, "LICENSE"));

  if (isWindows) {
    const source = path.join(releaseDir, "node.exe");
    if (!existsSync(source)) throw new Error(`node.exe missing from ${archive}`);
    copyFileSync(source, path.join(runtimeRoot, "node.exe"));
    console.log(`node-runtime: staged ${path.join(runtimeRoot, "node.exe")}`);
  } else {
    const source = path.join(releaseDir, "bin", "node");
    if (!existsSync(source)) throw new Error(`bin/node missing from ${archive}`);
    mkdirSync(path.join(runtimeRoot, "bin"), { recursive: true });
    const target = path.join(runtimeRoot, "bin", "node");
    copyFileSync(source, target);
    chmodSync(target, 0o755);
    console.log(`node-runtime: staged ${target}`);
  }
  const version = execFileSync(
    isWindows ? path.join(runtimeRoot, "node.exe") : path.join(runtimeRoot, "bin", "node"),
    ["--version"],
    { encoding: "utf8" }
  ).trim();
  if (version !== `v${NODE_VERSION}`) {
    throw new Error(`staged runtime reports ${version}, expected v${NODE_VERSION}`);
  }
  writeFileSync(
    path.join(runtimeRoot, "VERSION"),
    `Node.js ${version} (LTS) — official ${key} binary, SHA-256 pinned in scripts/fetch-node-runtime.mjs\n`
  );
  console.log(`node-runtime: ready (${version}, ${key})`);
} finally {
  rmSync(workDir, { recursive: true, force: true });
}
