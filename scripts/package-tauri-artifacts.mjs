#!/usr/bin/env node
/**
 * package-tauri-artifacts.mjs — collect Tauri Windows artifacts into dist-tauri/.
 *
 * `tauri build --bundles nsis,msi` writes versioned file names
 * (`mmo-chip_2.1.0_x64-setup.exe`, `mmo-chip_2.1.0_x64_en-US.msi`) next to the
 * release binary. This script copies them under the stable release names and
 * builds the portable ZIP beside them:
 *
 *   dist-tauri/mmo-chip-a-windows-x64-setup.exe     NSIS installer (copied)
 *   dist-tauri/mmo-chip-a-windows-x64.msi           WiX MSI (copied)
 *   dist-tauri/mmo-chip-a-windows-x64-portable.zip  portable tree (built)
 *   dist-tauri/SHA256SUMS.txt                       checksums for the above
 *
 * The portable ZIP mirrors the installed layout: `mmo-chip.exe`,
 * `WebView2Loader.dll`, `resources/{app,bin,runtime}`, `installers/` and a
 * short README. It is not a single-file EXE; it expects to be extracted to a
 * writable directory first.
 *
 * Output is gitignored (`dist-tauri/`). Run after `desktop:tauri:build:win`.
 *
 * Usage: node scripts/package-tauri-artifacts.mjs [--skip-zip]
 */
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync, copyFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ZipArchive } from "archiver";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const skipZip = process.argv.includes("--skip-zip");

const config = JSON.parse(
  readFileSync(path.join(repoRoot, "desktop-tauri", "src-tauri", "tauri.conf.json"), "utf8")
);
const version = config.version;
const productName = config.productName;

const targetRelease = path.join(repoRoot, "desktop-tauri", "src-tauri", "target", "release");
const stagingRoot = path.join(repoRoot, "desktop-tauri", "build", "staging");
const resourcesRoot = path.join(stagingRoot, "resources");
const installersRoot = path.join(stagingRoot, "installers");
const outDir = path.join(repoRoot, "dist-tauri");

const baseName = "mmo-chip-a-windows-x64";
const setupName = `${baseName}-setup.exe`;
const msiName = `${baseName}.msi`;
const portableName = `${baseName}-portable.zip`;

const required = [
  path.join(targetRelease, "mmo-chip.exe"),
  path.join(targetRelease, "WebView2Loader.dll"),
  path.join(resourcesRoot, "app"),
  path.join(resourcesRoot, "bin"),
  path.join(resourcesRoot, "runtime"),
  path.join(installersRoot, "setup_ml.bat"),
  path.join(targetRelease, "bundle", "nsis", `${productName}_${version}_x64-setup.exe`),
  path.join(targetRelease, "bundle", "msi", `${productName}_${version}_x64_en-US.msi`)
];
const missing = required.filter((candidate) => !existsSync(candidate));
if (missing.length > 0) {
  console.error("package-tauri-artifacts: missing build outputs:");
  for (const item of missing) console.error(`  ${path.relative(repoRoot, item)}`);
  console.error("Run `npm run desktop:tauri:build:win` first.");
  process.exit(1);
}

mkdirSync(outDir, { recursive: true });

const outputs = [];
function copyArtifact(from, name) {
  const to = path.join(outDir, name);
  copyFileSync(from, to);
  outputs.push(to);
  console.log(`copied  ${name}  (${(statSync(to).size / 1048576).toFixed(2)} MiB)`);
}

copyArtifact(path.join(targetRelease, "bundle", "nsis", `${productName}_${version}_x64-setup.exe`), setupName);
copyArtifact(path.join(targetRelease, "bundle", "msi", `${productName}_${version}_x64_en-US.msi`), msiName);

const portableReadme = `MMO-CHIP-A ${version} — Windows x64 portable build
====================================================================

This folder is the unpacked portable application. Extract the ZIP to a
writable directory (for example C:\\Tools\\mmo-chip) and run mmo-chip.exe.

Launch modes
------------
  mmo-chip.exe                       default: local backend + desktop window
  mmo-chip.exe --local               same, explicit local mode
  mmo-chip.exe --local --portable    keep data next to the exe in .\\portable-data\\
  mmo-chip.exe --serve               backend on the LAN, tray icon only
  mmo-chip.exe --connect <url>       connect to a remote MMO-CHIP server
  mmo-chip.exe --dev-vite            load the frontend from Vite (dev)

User data
---------
By default the shell reuses the Electron-compatible data directory:
%APPDATA%\\mmo-chip\\  (data\\, logs\\, window.json, connection.json)
Use --user-data-dir=<dir> for an isolated profile, or --portable for
portable-data\\ beside mmo-chip.exe. Portable mode is explicit; nothing is
migrated or copied automatically.

Requirements
------------
Microsoft Edge WebView2 Runtime (the installer bootstrapper fetches it if
missing; the portable tree does not install it). The bundled Node.js runtime
and all application resources live under resources\\.

Files
-----
  mmo-chip.exe            desktop shell (Tauri 2)
  WebView2Loader.dll      WebView2 loader for this build
  resources\\app          frontend, backend and node_modules
  resources\\bin          SPICE / LVS helper binaries
  resources\\runtime      bundled Node.js 24.24.0 LTS runtime
  installers\\            optional ML sidecar install scripts
`;
const readmePath = path.join(outDir, `${baseName}-portable-README.txt`);
writeFileSync(readmePath, portableReadme, "utf8");

if (!skipZip) {
  const zipPath = path.join(outDir, portableName);
  rmSync(zipPath, { force: true });
  await new Promise((resolve, reject) => {
    const output = createWriteStream(zipPath);
    const archive = new ZipArchive({ zlib: { level: 6 } });
    output.on("close", resolve);
    output.on("error", reject);
    archive.on("warning", (error) => {
      if (error.code === "ENOENT") console.warn(`zip warning: ${error.message}`);
      else reject(error);
    });
    archive.on("error", reject);
    archive.pipe(output);

    archive.file(path.join(targetRelease, "mmo-chip.exe"), { name: "mmo-chip.exe" });
    archive.file(path.join(targetRelease, "WebView2Loader.dll"), { name: "WebView2Loader.dll" });
    archive.directory(resourcesRoot, "resources");
    archive.directory(installersRoot, "installers");
    archive.append(portableReadme, { name: "README.txt" });
    archive.finalize();
  });
  outputs.push(zipPath);
  console.log(`zipped  ${portableName}  (${(statSync(zipPath).size / 1048576).toFixed(2)} MiB)`);
}
rmSync(readmePath, { force: true });

async function sha256(file) {
  const hash = createHash("sha256");
  await new Promise((resolve, reject) => {
    createReadStream(file)
      .on("data", (chunk) => hash.update(chunk))
      .on("end", resolve)
      .on("error", reject);
  });
  return hash.digest("hex");
}

const sumsPath = path.join(outDir, "SHA256SUMS.txt");
const lines = [];
for (const file of outputs) {
  const digest = await sha256(file);
  lines.push(`${digest}  ${path.basename(file)}`);
  console.log(`sha256  ${path.basename(file)}  ${digest}`);
}
writeFileSync(sumsPath, `${lines.join("\n")}\n`, "utf8");
console.log(`wrote   ${path.relative(repoRoot, sumsPath)}`);
