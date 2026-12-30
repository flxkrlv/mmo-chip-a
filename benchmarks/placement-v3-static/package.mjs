/**
 * Build the portable static ZIP (relative links, all gallery resources) and
 * verify it by unpacking into a fresh directory and running verify.mjs on it.
 *
 * Output (gitignored):
 *   benchmarks/placement-v3-static/placement-v3-static.zip
 *   benchmarks/placement-v3-static/qa-output/unpacked/   (verification copy)
 *
 * Uses a tiny self-contained ZIP writer/reader (deflate, fixed timestamps)
 * so no external zip tool or network is required.
 */
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.join(here, "dist");
const zipPath = path.join(here, "placement-v3-static.zip");
const qaDir = path.join(here, "qa-output");
const unpackedDir = path.join(qaDir, "unpacked");

if (!existsSync(path.join(distDir, "index.html"))) {
  console.error(`Gallery not generated: ${path.join(distDir, "index.html")} is missing.`);
  console.error("Run `npm run benchmark:v3:generate` (full) or `npm run benchmark:v3:demo` (fast) first.");
  process.exit(2);
}

// ---- CRC32 + minimal ZIP read/write ---------------------------------------
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function walkFiles(dir, base = dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, "en"))) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, base, out);
    else if (entry.isFile()) out.push({ full, name: path.relative(base, full).replace(/\\/g, "/") });
  }
  return out;
}
const files = walkFiles(distDir);

// Fixed DOS timestamp: 2026-01-01 00:00:00 for deterministic archives.
const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;
const dosTime = 0;
const localParts = [];
const centralParts = [];
let offset = 0;
for (const file of files) {
  const data = readFileSync(file.full);
  const nameBuf = Buffer.from(file.name, "utf8");
  const compressed = deflateRawSync(data, { level: 9 });
  const useDeflate = compressed.length < data.length;
  const payload = useDeflate ? compressed : data;
  const method = useDeflate ? 8 : 0;
  const crc = crc32(data);
  const flags = 0x0800; // UTF-8 names
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(flags, 6);
  local.writeUInt16LE(method, 8);
  local.writeUInt16LE(dosTime, 10);
  local.writeUInt16LE(dosDate, 12);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(payload.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(nameBuf.length, 26);
  local.writeUInt16LE(0, 28);
  localParts.push(local, nameBuf, payload);

  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(flags, 8);
  central.writeUInt16LE(method, 10);
  central.writeUInt16LE(dosTime, 12);
  central.writeUInt16LE(dosDate, 14);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(payload.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(nameBuf.length, 28);
  central.writeUInt16LE(0, 30);
  central.writeUInt16LE(0, 32);
  central.writeUInt16LE(0, 34);
  central.writeUInt16LE(0, 36);
  central.writeUInt32LE(0, 38);
  central.writeUInt32LE(offset, 42);
  centralParts.push(central, nameBuf);
  offset += 30 + nameBuf.length + payload.length;
}
const centralBuf = Buffer.concat(centralParts);
const eocd = Buffer.alloc(22);
eocd.writeUInt32LE(0x06054b50, 0);
eocd.writeUInt16LE(0, 4);
eocd.writeUInt16LE(0, 6);
eocd.writeUInt16LE(files.length, 8);
eocd.writeUInt16LE(files.length, 10);
eocd.writeUInt32LE(centralBuf.length, 12);
eocd.writeUInt32LE(offset, 16);
eocd.writeUInt16LE(0, 20);
const zipBuf = Buffer.concat([...localParts, centralBuf, eocd]);
writeFileSync(zipPath, zipBuf);

// ---- Unpack into a fresh directory and verify -----------------------------
rmSync(unpackedDir, { recursive: true, force: true });
mkdirSync(unpackedDir, { recursive: true });
const eocdPos = zipBuf.length - 22;
if (zipBuf.readUInt32LE(eocdPos) !== 0x06054b50) throw new Error("ZIP EOCD not found after write");
const entryCount = zipBuf.readUInt16LE(eocdPos + 10);
const cdOffset = zipBuf.readUInt32LE(eocdPos + 16);
let pos = cdOffset;
let extracted = 0;
for (let i = 0; i < entryCount; i++) {
  if (zipBuf.readUInt32LE(pos) !== 0x02014b50) throw new Error("ZIP central directory signature mismatch");
  const method = zipBuf.readUInt16LE(pos + 10);
  const crc = zipBuf.readUInt32LE(pos + 16);
  const compSize = zipBuf.readUInt32LE(pos + 20);
  const uncompSize = zipBuf.readUInt32LE(pos + 24);
  const nameLen = zipBuf.readUInt16LE(pos + 28);
  const extraLen = zipBuf.readUInt16LE(pos + 30);
  const commentLen = zipBuf.readUInt16LE(pos + 32);
  const localOffset = zipBuf.readUInt32LE(pos + 42);
  const name = zipBuf.subarray(pos + 46, pos + 46 + nameLen).toString("utf8");
  pos += 46 + nameLen + extraLen + commentLen;
  if (name.includes("..") || path.isAbsolute(name)) throw new Error(`Unsafe ZIP entry: ${name}`);
  const lNameLen = zipBuf.readUInt16LE(localOffset + 26);
  const lExtraLen = zipBuf.readUInt16LE(localOffset + 28);
  const dataStart = localOffset + 30 + lNameLen + lExtraLen;
  const payload = zipBuf.subarray(dataStart, dataStart + compSize);
  const data = method === 8 ? inflateRawSync(payload) : Buffer.from(payload);
  if (data.length !== uncompSize) throw new Error(`Unpacked size mismatch for ${name}`);
  if (crc32(data) !== crc) throw new Error(`CRC mismatch for ${name}`);
  const out = path.join(unpackedDir, ...name.split("/"));
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, data);
  extracted++;
}
if (extracted !== files.length) throw new Error(`Expected ${files.length} files, unpacked ${extracted}`);

console.log(`wrote ${zipPath} (${(zipBuf.length / 1024 / 1024).toFixed(2)} MB, ${files.length} files)`);
console.log(`unpacked ${extracted} files to ${unpackedDir}`);

// Run the full static verifier on the unpacked copy (all links are relative).
try {
  const out = execFileSync(process.execPath, [path.join(here, "verify.mjs"), `--dist=${unpackedDir}`, "--quiet"], {
    cwd: here,
    encoding: "utf8",
  });
  console.log(`unpacked verify: ${out.trim()}`);
} catch (error) {
  console.error("unpacked verification FAILED:");
  console.error(error.stdout || "");
  console.error(error.stderr || "");
  process.exit(1);
}
