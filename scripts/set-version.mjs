#!/usr/bin/env node
// One-shot version bump for the whole repo. Every place that carries the
// release version moves together, so no file can drift behind the tag:
//   package.json (root + shared/frontend/backend workspaces)
//   package-lock.json (root + the four workspace entries, never deps)
//   desktop/package.json + desktop/package-lock.json (electron-builder artifact name)
//   desktop-tauri/package.json + package-lock.json, src-tauri/tauri.conf.json,
//   src-tauri/Cargo.toml (Tauri shell + installer/portable artifact names)
//   backend/src/api/mcp.ts SERVER_VERSION (MCP serverInfo.version)
//
//   npm run version:set -- 2.1.0
//   npm test && npm run desktop:build:win
import { readFileSync, writeFileSync } from "node:fs";

const version = process.argv[2];
if (!version || !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) {
  console.error("usage: npm run version:set -- <semver>   (e.g. 2.1.0)");
  process.exit(1);
}

function writeJson(path, mutate) {
  const data = JSON.parse(readFileSync(path, "utf8"));
  mutate(data);
  writeFileSync(path, JSON.stringify(data, null, 2) + "\n");
  console.log(`${path} -> ${version}`);
}

for (const f of [
  "package.json",
  "shared/package.json",
  "frontend/package.json",
  "backend/package.json",
  "desktop/package.json",
  "desktop-tauri/package.json",
]) {
  writeJson(f, (d) => (d.version = version));
}

// Lockfiles: only the entries npm owns for this repo (root + workspaces).
// Dependency versions (fs-extra 10.1.0, is-unicode-supported 0.1.0, …) stay put.
writeJson("package-lock.json", (l) => {
  l.version = version;
  for (const key of ["", "backend", "frontend", "shared"]) {
    if (l.packages?.[key]) l.packages[key].version = version;
  }
});
writeJson("desktop/package-lock.json", (l) => {
  l.version = version;
  if (l.packages?.[""]) l.packages[""].version = version;
});
writeJson("desktop-tauri/package-lock.json", (l) => {
  l.version = version;
  if (l.packages?.[""]) l.packages[""].version = version;
});
writeJson("desktop-tauri/src-tauri/tauri.conf.json", (d) => (d.version = version));

// Cargo.toml package version (the [package] table's own version line only).
const cargoPath = "desktop-tauri/src-tauri/Cargo.toml";
const cargo = readFileSync(cargoPath, "utf8");
const patchedCargo = cargo.replace(
  /(\[package\][\s\S]*?^version = ")[^"]*(")/m,
  `$1${version}$2`,
);
if (patchedCargo === cargo && !cargo.includes(`version = "${version}"`)) {
  console.error(`${cargoPath}: [package] version pattern not found`);
  process.exit(1);
}
writeFileSync(cargoPath, patchedCargo);
console.log(`${cargoPath} -> ${version}`);

// MCP initialize answer: serverInfo.version
const mcpPath = "backend/src/api/mcp.ts";
const mcp = readFileSync(mcpPath, "utf8");
const patched = mcp.replace(
  /const SERVER_VERSION = "[^"]*";/,
  `const SERVER_VERSION = "${version}";`,
);
if (patched === mcp && !mcp.includes(`const SERVER_VERSION = "${version}";`)) {
  console.error(`${mcpPath}: SERVER_VERSION pattern not found`);
  process.exit(1);
}
writeFileSync(mcpPath, patched);
console.log(`${mcpPath} -> ${version}`);

console.log("\nnext: npm test && npm run desktop:build:win");
