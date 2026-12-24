/**
 * projectIO.ts — Export / Import project bundles (ZIP).
 *
 * Export:  POST /api/dies/:dieId/export-project
 * Import:  POST /api/dies/import-project
 *
 * Export modes:
 *   light — annotations + metadata + SPICE config + netlists only
 *   full  — light + original die image(s) + overlay images
 *
 * Import: accepts a ZIP (produced by export) and reconstructs the die.
 *         On conflict (existing dieId) returns 409 with die info.
 *         Use ?name=XXX to import under a new name/ID.
 */

import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { promises as fs } from "node:fs";
import path from "node:path";
import { Router } from "express";
import multer from "multer";
import { ZipArchive } from "archiver";
import type { Archiver } from "archiver";
import { MAX_PROJECT_ARCHIVE_BYTES, ZipStreamError, ZipStreamReader, type ZipEntry } from "./zipStream.js";
import {
  preGenerateFullPyramid,
  type OverlayImageManifest
} from "./overlayImages.js";
import { listDieRecords, readDieRecord, writeDieRecord, writeJsonAtomic } from "../store.js";
import { prepareFolderProject, resolveProjectDir, unregisterFolderShortcut } from "../projectLayout.js";
import { convertToPyramidalTiff } from "../dieImport/importer.js";
import { qoiToPyramidalTiff } from "../qoiImage.js";
import {
  archiveImageToProjectLibrary,
  parseLibraryAssetFileName,
  readImageLibraryIndex,
  sanitizeImportedImageLibraryIndex
} from "../imageLibrary.js";
import type { ImageLibraryIndex } from "../imageLibrary.js";
import type { ImageLibraryFormat } from "shared/imageLibrary";
import type { createTileScheduler } from "../tileScheduler.js";
import type { DieRecord } from "../types.js";

// ═════════════════════════════════════════════════════════════════════
// Helpers
// ═════════════════════════════════════════════════════════════════════

function sanitizeName(input: string): string {
  // Keep Unicode letters/digits (Cyrillic project names must survive in the
  // downloaded ZIP filename); collapse everything else to single dashes.
  return input
    .normalize("NFKC")
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/(^-|-$)/g, "");
}

function deriveId(name: string): string {
  const hash = createHash("sha256")
    .update(name + Date.now())
    .digest("hex")
    .slice(0, 12);
  return `import-${hash}`;
}

async function fileExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

function readJsonSafe<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

async function ensureDir(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
}

const SAFE_OVERLAY_SOURCE_ID = /^[a-zA-Z0-9_-]+$/;
const OVERLAY_ORIGINAL_NAME = /^original\.(?:png|jpe?g|webp|tiff?|qoi)$/i;
/** Archive-restored base originals worth re-encoding into pyramidal TIFFs. */
const NON_TIFF_ORIGINAL = /\.(?:png|jpe?g|webp)$/i;
const QOI_ORIGINAL = /\.qoi$/i;

/** Reject archive traversal and keep all imported paths within their assigned root. */
function archiveRelativePath(entryName: string, prefix: string): string | null {
  if (!entryName.startsWith(prefix)) return null;
  const relative = entryName.slice(prefix.length);
  if (
    !relative ||
    relative.startsWith("/") ||
    relative.includes("\\") ||
    path.posix.isAbsolute(relative) ||
    relative.split("/").some((part) => !part || part === "." || part === "..")
  ) {
    throw new ProjectIOError(400, `Unsafe archive path: ${entryName}`);
  }
  return relative;
}

function archiveTarget(root: string, relative: string): string {
  const resolvedRoot = path.resolve(root);
  const target = path.resolve(resolvedRoot, ...relative.split("/"));
  if (!target.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new ProjectIOError(400, `Unsafe archive path: ${relative}`);
  }
  return target;
}

async function appendCompactOverlayImages(
  archive: Archiver,
  overlayDir: string
): Promise<void> {
  let entries: import("node:fs").Dirent[];
  try {
    entries = await fs.readdir(overlayDir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || !SAFE_OVERLAY_SOURCE_ID.test(entry.name)) continue;
    const sourceDir = path.join(overlayDir, entry.name);
    const manifestFile = path.join(sourceDir, "manifest.json");
    let manifest: OverlayImageManifest;
    try {
      manifest = JSON.parse(await fs.readFile(manifestFile, "utf8")) as OverlayImageManifest;
    } catch {
      continue;
    }
    if (!manifest || manifest.id !== entry.name) continue;
    const originalName = path.basename(manifest.originalPath);
    if (!OVERLAY_ORIGINAL_NAME.test(originalName)) continue;
    const originalFile = path.join(sourceDir, originalName);
    if (!(await fileExists(originalFile))) continue;
    // Do not leak a host-specific originalPath in the portable archive.
    archive.append(
      JSON.stringify({ ...manifest, originalPath: originalName }, null, 2),
      { name: `overlay-images/${entry.name}/manifest.json` }
    );
    archive.file(originalFile, {
      name: `overlay-images/${entry.name}/${originalName}`
    });
  }
}

const LIBRARY_ORIGINAL_NAME = /^[a-f0-9]{64}\.(?:png|jpg|webp|tif|qoi)$/;

const WORKSPACE_SESSIONS_ENTRY = "image-workspace/sessions.json";

function validateWorkspaceSessionsFile(text: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ProjectIOError(400, "Invalid image-workspace/sessions.json");
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    Array.isArray(parsed) ||
    !Array.isArray((parsed as { sessions?: unknown }).sessions)
  ) {
    throw new ProjectIOError(400, "Invalid image-workspace/sessions.json");
  }
  const sessions = (parsed as { sessions: unknown[] }).sessions.filter(
    (session): session is { id: string } =>
      typeof session === "object" &&
      session !== null &&
      typeof (session as { id?: unknown }).id === "string" &&
      /^ws-[a-f0-9]{12}$/.test((session as { id: string }).id)
  );
  return `${JSON.stringify({ version: 1, sessions }, null, 2)}\n`;
}

async function appendWorkspaceSessions(archive: Archiver, dieDir: string): Promise<void> {
  const p = path.join(dieDir, "image-workspace", "sessions.json");
  if (!(await fileExists(p))) return;
  try {
    const text = await fs.readFile(p, "utf8");
    if (text.length > MAX_TEXT_ENTRY_BYTES) return;
    const valid = validateWorkspaceSessionsFile(text);
    archive.append(valid, { name: WORKSPACE_SESSIONS_ENTRY });
  } catch {
    // Malformed local sessions are skipped on export rather than leaking.
  }
}

async function appendProjectImageLibrary(archive: Archiver, dieDir: string): Promise<void> {
  const root = path.join(dieDir, "image-library");
  if (!(await fileExists(path.join(root, "index.json")))) return;
  const index = await readImageLibraryIndex(root);
  // Re-sanitize on export so stale/missing records never leave the machine.
  const present = new Map<string, ImageLibraryFormat>();
  const filesToSend: string[] = [];
  const entries = await fs.readdir(root).catch(() => [] as string[]);
  for (const asset of index.assets) {
    const match = entries.find((name) => {
      const parsed = parseLibraryAssetFileName(name);
      return parsed?.id === asset.id;
    });
    if (!match) continue;
    const parsed = parseLibraryAssetFileName(match);
    if (!parsed) continue;
    present.set(asset.id, parsed.format);
    filesToSend.push(match);
  }
  const sanitized = sanitizeImportedImageLibraryIndex(
    { collections: index.collections, assets: index.assets },
    present
  );
  archive.append(JSON.stringify(sanitized, null, 2), { name: "image-library/index.json" });
  for (const name of filesToSend) {
    archive.file(path.join(root, name), { name: `image-library/${name}` });
  }
}

// ═════════════════════════════════════════════════════════════════════
// Error
// ═════════════════════════════════════════════════════════════════════

class ProjectIOError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ProjectIOError";
    this.status = status;
  }
}

// ═════════════════════════════════════════════════════════════════════
// Export — queues files into an archive (does NOT finalize)
// ═════════════════════════════════════════════════════════════════════

async function queueExport(
  dataRoot: string,
  dieId: string,
  body: { mode?: string; preferences?: string | null; deviceRegistry?: string | null; analogNames?: string | null }
): Promise<{ archive: Archiver; filename: string }> {
  const record = await readDieRecord(dataRoot, dieId);
  const mode = body.mode === "full" ? "full" : "light";

  const archive: Archiver = new ZipArchive({ zlib: { level: 0 } }); // store — images already compressed
  // Folder projects live outside <dataRoot>; resolve so export reads the
  // actual project folder (metadata/annotations/names/original/overlays).
  const { dir: dieDir, overlayDir } = await resolveProjectDir(dataRoot, dieId);
  const dieName = sanitizeName(record.name) || "project";
  const filename = `mmochip-${dieName}-${mode}.zip`;

  async function measure(label: string, fn: () => Promise<void>) {
    await fn();
  }

  // 1. metadata.json
  await measure("metadata.json", async () => {
    const p = path.join(dieDir, "metadata.json");
    if (await fileExists(p)) archive.file(p, { name: "metadata.json" });
  });

  // 2. annotations.json
  await measure("annotations.json", async () => {
    const p = path.join(dieDir, "annotations.json");
    if (await fileExists(p)) archive.file(p, { name: "annotations.json" });
  });

  // 3. spice_config.json (optional)
  await measure("spice_config.json", async () => {
    const p = path.join(dieDir, "spice_config.json");
    if (await fileExists(p)) archive.file(p, { name: "spice_config.json" });
  });

  // 3b. analog-devices.json (optional) — per-project analog device names
  await measure("analog-devices.json", async () => {
    const p = path.join(dieDir, "analog-devices.json");
    if (await fileExists(p)) archive.file(p, { name: "analog-devices.json" });
  });

  // 4. export/ netlists (optional)
  await measure("export/ netlists", async () => {
    const d = path.join(dieDir, "export");
    if (await fileExists(d)) archive.directory(d, "export");
  });

  // 4b. comment-images/ (optional) — images attached to comments (MCP renders)
  await measure("comment-images/", async () => {
    const d = path.join(dieDir, "comment-images");
    if (await fileExists(d)) archive.directory(d, "comment-images");
  });

  // 5. preferences.json (optional, from frontend)
  await measure("preferences.json", async () => {
    if (body.preferences) archive.append(body.preferences, { name: "preferences.json" });
  });

  // 6. device-registry.json (optional) — analog device names, overrides, UUID identity
  await measure("device-registry.json", async () => {
    if (body.deviceRegistry) archive.append(body.deviceRegistry, { name: "device-registry.json" });
  });

  // 7. analog-names.json (optional) — legacy name map
  await measure("analog-names.json", async () => {
    if (body.analogNames) archive.append(body.analogNames, { name: "analog-names.json" });
  });

  // 7b. Project settings (Gate 5) — portable project-scoped settings document.
  await measure("settings.json", async () => {
    const p = path.join(dieDir, "settings.json");
    if (await fileExists(p)) archive.file(p, { name: "settings.json" });
  });

  // 7c. Project image library (Gate 6) — originals + index only; derivative
  // thumbnails/previews are regenerated lazily on the target machine.
  await measure("image-library/", async () => {
    await appendProjectImageLibrary(archive, dieDir);
  });

  // 7d. Image Workspace saved sessions (Gate 7) — portable with the project.
  await measure(WORKSPACE_SESSIONS_ENTRY, async () => {
    await appendWorkspaceSessions(archive, dieDir);
  });

  // 8. Full mode extras — iterate manually for size logging
  if (mode === "full") {
    await measure("original/ die image", async () => {
      const d = path.join(dieDir, "original");
      if (await fileExists(d)) {
        for (const f of await fs.readdir(d)) {
          const fp = path.join(d, f);
          archive.file(fp, { name: `original/${f}` });
        }
      }
    });

    await measure("overlay-images/", async () => {
      await appendCompactOverlayImages(archive, overlayDir);
    });
  }

  return { archive, filename };
}

// ═════════════════════════════════════════════════════════════════════
// Import
// ═════════════════════════════════════════════════════════════════════

const MAX_TEXT_ENTRY_BYTES = 16 * 1024 * 1024;
const MAX_PROJECT_ENTRY_COUNT = 100_000;

function singleEntry(entries: ZipEntry[], name: string): ZipEntry | null {
  const matches = entries.filter((entry) => !entry.isDirectory && entry.entryName === name);
  if (matches.length > 1) throw new ProjectIOError(400, `Duplicate ZIP entry: ${name}`);
  return matches[0] ?? null;
}

async function readStagedText(file: string): Promise<string | null> {
  try {
    const stat = await fs.stat(file);
    if (stat.size > MAX_TEXT_ENTRY_BYTES) throw new ProjectIOError(400, "Project settings entry is too large");
    return await fs.readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function handleImport(
  dataRoot: string,
  tileScheduler: ReturnType<typeof createTileScheduler>,
  zipPath: string,
  renameTo?: string,
  targetFolder?: string
): Promise<{ dieId: string; preferences: string | null; deviceRegistry: string | null; analogNames: string | null }> {
  const archive = await ZipStreamReader.open(zipPath);
  const stagingRoot = path.join(dataRoot, "tmp", `project-import-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  const stagedDieDir = path.join(stagingRoot, "die");
  const stagedOverlayDir = path.join(stagingRoot, "overlay-images");
  const stagedLibraryDir = path.join(stagingRoot, "image-library");
  const stagedExtrasDir = path.join(stagingRoot, "extras");
  let targetDieId = "";
  let dieDir = "";
  let overlayDir = "";
  let libraryDir = "";
  let dieMoved = false;
  let overlayMoved = false;
  let libraryMoved = false;

  try {
    if (archive.entries.length > MAX_PROJECT_ENTRY_COUNT) {
      throw new ProjectIOError(400, "ZIP contains too many entries");
    }

    const metadataEntry = singleEntry(archive.entries, "metadata.json");
    if (!metadataEntry) throw new ProjectIOError(400, "ZIP must contain metadata.json");
    const metaRaw = await archive.readEntryText(metadataEntry, MAX_TEXT_ENTRY_BYTES);
    const meta = readJsonSafe<DieRecord>(metaRaw, null as unknown as DieRecord);
    if (!meta || !meta.id) throw new ProjectIOError(400, "Invalid metadata.json");

    targetDieId = meta.id;
    let targetName = meta.name;
    if (renameTo) {
      targetDieId = deriveId(renameTo);
      targetName = renameTo;
    }

    if (targetFolder) {
      // Create (or validate) the folder project up-front so the destination is
      // registered and any conflict (already a project / not empty) fails here.
      const prepared = await prepareFolderProject(dataRoot, targetFolder, {
        name: targetName
      });
      targetDieId = prepared.id;
      targetName = prepared.name;
      dieDir = prepared.dir;
      overlayDir = path.join(prepared.dir, "overlay-images");
      libraryDir = path.join(prepared.dir, "image-library");
    } else {
      dieDir = path.join(dataRoot, "dies", targetDieId);
      overlayDir = path.join(dataRoot, "overlay-images", targetDieId);
      libraryDir = path.join(dieDir, "image-library");
      if (await fileExists(dieDir)) {
        throw new ProjectIOError(
          409,
          JSON.stringify({
            error: "die_already_exists",
            dieId: targetDieId,
            name: targetName,
            originalDieId: meta.id
          })
        );
      }
      if (await fileExists(overlayDir)) {
        throw new ProjectIOError(409, `Project resources already exist for ${targetName}`);
      }
    }

    const allDies = await listDieRecords(dataRoot);
    const namesInUse = new Set(allDies.filter((d) => d.id !== targetDieId).map((d) => d.name));
    if (namesInUse.has(targetName)) {
      let suffix = 2;
      let candidate = `${targetName} (${suffix})`;
      while (namesInUse.has(candidate)) {
        suffix += 1;
        candidate = `${targetName} (${suffix})`;
      }
      targetName = candidate;
    }

    await ensureDir(path.join(stagedDieDir, "original"));
    await ensureDir(path.join(stagedDieDir, "tiles"));
    await ensureDir(stagedOverlayDir);
    await ensureDir(stagedExtrasDir);
    await ensureDir(path.join(stagedDieDir, "image-workspace"));

    const seenSingleEntries = new Set<string>(["metadata.json"]);
    const importedOverlays = new Map<string, { manifest?: string; original?: { name: string; path: string } }>();
    const importedLibraryFiles = new Map<string, ImageLibraryFormat>();
    let libraryIndexEntry: string | null = null;
    let hasLibraryEntries = false;
    let restoredOriginalRelative: string | null = null;

    for (const entry of archive.entries) {
      if (entry.isDirectory || entry.entryName === "metadata.json") continue;

      if (
        entry.entryName === "annotations.json" ||
        entry.entryName === "spice_config.json" ||
        entry.entryName === "analog-devices.json" ||
        entry.entryName === "settings.json" ||
        entry.entryName === WORKSPACE_SESSIONS_ENTRY ||
        entry.entryName === "preferences.json" ||
        entry.entryName === "device-registry.json" ||
        entry.entryName === "analog-names.json"
      ) {
        if (seenSingleEntries.has(entry.entryName)) {
          throw new ProjectIOError(400, `Duplicate ZIP entry: ${entry.entryName}`);
        }
        seenSingleEntries.add(entry.entryName);
        const target =
          entry.entryName === "annotations.json" ||
          entry.entryName === "spice_config.json" ||
          entry.entryName === "analog-devices.json" ||
          entry.entryName === "settings.json" ||
          entry.entryName === WORKSPACE_SESSIONS_ENTRY
            ? path.join(stagedDieDir, entry.entryName)
            : path.join(stagedExtrasDir, entry.entryName);
        await archive.extractEntry(entry, target);
        continue;
      }

      if (entry.entryName.startsWith("export/")) {
        const relative = archiveRelativePath(entry.entryName, "export/");
        if (relative) await archive.extractEntry(entry, archiveTarget(path.join(stagedDieDir, "export"), relative));
        continue;
      }

      if (entry.entryName.startsWith("comment-images/")) {
        const relative = archiveRelativePath(entry.entryName, "comment-images/");
        if (relative) await archive.extractEntry(entry, archiveTarget(path.join(stagedDieDir, "comment-images"), relative));
        continue;
      }

      if (entry.entryName.startsWith("original/")) {
        const relative = archiveRelativePath(entry.entryName, "original/");
        if (!relative) continue;
        await archive.extractEntry(entry, archiveTarget(path.join(stagedDieDir, "original"), relative));
        restoredOriginalRelative ??= relative;
        continue;
      }

      if (entry.entryName.startsWith("image-library/")) {
        const relative = archiveRelativePath(entry.entryName, "image-library/");
        if (!relative) continue;
        if (relative.includes("/")) {
          throw new ProjectIOError(400, `Invalid image library archive entry: ${entry.entryName}`);
        }
        hasLibraryEntries = true;
        const parsed = parseLibraryAssetFileName(relative);
        if (relative === "index.json") {
          if (libraryIndexEntry) {
            throw new ProjectIOError(400, "Duplicate ZIP entry: image-library/index.json");
          }
          libraryIndexEntry = archiveTarget(stagedLibraryDir, "index.json");
          await archive.extractEntry(entry, libraryIndexEntry);
        } else if (parsed) {
          if (importedLibraryFiles.has(relative)) {
            throw new ProjectIOError(400, `Duplicate image library entry: ${relative}`);
          }
          importedLibraryFiles.set(relative, parsed.format);
          await archive.extractEntry(entry, archiveTarget(stagedLibraryDir, relative));
        } else {
          throw new ProjectIOError(400, `Invalid image library archive entry: ${entry.entryName}`);
        }
        continue;
      }

      if (entry.entryName.startsWith("overlay-images/")) {
        const relative = archiveRelativePath(entry.entryName, "overlay-images/");
        if (!relative) continue;
        const parts = relative.split("/");
        if (parts.length !== 2 || !SAFE_OVERLAY_SOURCE_ID.test(parts[0])) {
          throw new ProjectIOError(400, `Invalid overlay archive entry: ${entry.entryName}`);
        }
        const [sourceId, fileName] = parts;
        const item = importedOverlays.get(sourceId) ?? {};
        const sourceDir = archiveTarget(stagedOverlayDir, sourceId);
        if (fileName === "manifest.json") {
          if (item.manifest) throw new ProjectIOError(400, `Duplicate overlay manifest: ${sourceId}`);
          item.manifest = path.join(sourceDir, "manifest.json");
          await archive.extractEntry(entry, item.manifest);
        } else if (OVERLAY_ORIGINAL_NAME.test(fileName)) {
          if (item.original) throw new ProjectIOError(400, `Duplicate overlay original: ${sourceId}`);
          const originalPath = path.join(sourceDir, fileName);
          item.original = { name: fileName, path: originalPath };
          await archive.extractEntry(entry, originalPath);
        } else {
          throw new ProjectIOError(400, `Unsupported overlay archive entry: ${entry.entryName}`);
        }
        importedOverlays.set(sourceId, item);
      }
      // Unknown top-level files are intentionally ignored to preserve compatibility
      // with project bundles created by newer versions of the application.
    }

    // Validate and rewrite imported workspace sessions so a malformed bundle
    // fails closed instead of landing in the project.
    const stagedSessions = path.join(stagedDieDir, "image-workspace", "sessions.json");
    if (await fileExists(stagedSessions)) {
      const raw = await readStagedText(stagedSessions);
      if (raw === null) throw new ProjectIOError(400, "Invalid image-workspace/sessions.json");
      const validated = validateWorkspaceSessionsFile(raw);
      await fs.writeFile(stagedSessions, validated, "utf8");
    }

    let resolvedOriginalPath: string | null = restoredOriginalRelative
      ? archiveTarget(path.join(dieDir, "original"), restoredOriginalRelative)
      : null;
    if (!resolvedOriginalPath && meta.originalPath && (await fileExists(meta.originalPath))) {
      resolvedOriginalPath = meta.originalPath;
    }

    // Bundles exported from projects created before die-shot imports converted
    // originals carry the raw PNG/JPEG instead. Lazy tile generation then
    // decodes the WHOLE image per tile, which makes a gigapixel scan take
    // tens of seconds per tile. Re-encode exactly like importDieShot does
    // (LZW is lossless). QOI originals stay QOI on the tile level — the
    // record's tileFormat drives the pyramid encoding — and are decoded once
    // into the pyramidal TIFF the sharp-based readers need. The file is
    // converted in staging; resolvedOriginalPath still points at the final
    // project directory, which the move below fills. Only archive-restored
    // files are touched; the absolute meta.originalPath fallback is left
    // alone because it may point at a user-owned folder outside this project.
    let baseTileFormat: DieRecord["tileFormat"] | undefined;
    if (resolvedOriginalPath && restoredOriginalRelative) {
      const stagedOriginal = archiveTarget(
        path.join(stagedDieDir, "original"),
        restoredOriginalRelative
      );
      const tiffRelative = `${path.parse(restoredOriginalRelative).name}.tif`;
      const stagedTiff = archiveTarget(path.join(stagedDieDir, "original"), tiffRelative);
      try {
        if (QOI_ORIGINAL.test(restoredOriginalRelative)) {
          await qoiToPyramidalTiff(stagedOriginal, stagedTiff);
          await fs.rm(stagedOriginal, { force: true });
          resolvedOriginalPath = archiveTarget(path.join(dieDir, "original"), tiffRelative);
          baseTileFormat = "qoi";
        } else if (NON_TIFF_ORIGINAL.test(restoredOriginalRelative)) {
          if (await fileExists(stagedTiff)) {
            // The bundle carried both the legacy source and a pyramid TIFF.
            await fs.rm(stagedOriginal, { force: true });
          } else {
            await convertToPyramidalTiff(stagedOriginal, stagedTiff);
            await fs.rm(stagedOriginal, { force: true });
          }
          resolvedOriginalPath = archiveTarget(path.join(dieDir, "original"), tiffRelative);
        }
      } catch (error) {
        console.warn(
          `[project-import] keeping raw original ${path.basename(stagedOriginal)}: ${(error as Error).message}`
        );
      }
    }

    const updatedMeta: DieRecord = {
      ...meta,
      id: targetDieId,
      name: targetName,
      originalPath: resolvedOriginalPath ?? meta.originalPath,
      ...(baseTileFormat ? { tileFormat: baseTileFormat } : {}),
      updatedAt: new Date().toISOString(),
      ...(targetFolder
        ? { location: "folder" as const, folderPath: dieDir, available: true }
        : {})
    };
    await fs.writeFile(path.join(stagedDieDir, "metadata.json"), `${JSON.stringify(updatedMeta, null, 2)}\n`, "utf8");
    if (targetFolder) {
      // Keep the on-disk marker consistent with the final name/id.
      await syncFolderManifest(dieDir, updatedMeta);
    }

    const reboundManifests: OverlayImageManifest[] = [];
    for (const [sourceId, item] of importedOverlays) {
      if (!item.manifest || !item.original) {
        throw new ProjectIOError(400, `Overlay ${sourceId} must contain manifest.json and original image`);
      }
      const manifestRaw = await readStagedText(item.manifest);
      const manifest = readJsonSafe<OverlayImageManifest>(manifestRaw ?? "", null as unknown as OverlayImageManifest);
      if (!manifest || manifest.id !== sourceId) {
        throw new ProjectIOError(400, `Invalid overlay manifest: ${sourceId}`);
      }
      // A QOI original is decoded once into the pyramidal TIFF the
      // sharp-based tile pipeline needs; the manifest then drives QOI tiles.
      let overlayOriginal = item.original;
      let overlayTileFormat = manifest.tileFormat;
      if (QOI_ORIGINAL.test(item.original.name)) {
        const tiffPath = path.join(path.dirname(item.original.path), "original.tif");
        await qoiToPyramidalTiff(item.original.path, tiffPath);
        await fs.rm(item.original.path, { force: true });
        overlayOriginal = { name: "original.tif", path: tiffPath };
        overlayTileFormat = "qoi";
      }
      const originalStat = await fs.stat(overlayOriginal.path);
      const reboundManifest: OverlayImageManifest = {
        ...manifest,
        id: sourceId,
        tileFormat: overlayTileFormat,
        originalPath: path.join(overlayDir, sourceId, overlayOriginal.name),
        originalFilename: manifest.originalFilename || overlayOriginal.name,
        size: originalStat.size,
        ready: true,
        updatedAt: new Date().toISOString()
      };
      await fs.writeFile(item.manifest, JSON.stringify(reboundManifest, null, 2), "utf8");
      reboundManifests.push(reboundManifest);
    }

    // Validate and rewrite the imported image library index against the
    // originals actually extracted. Orphan entries are dropped; originals
    // without an index fail closed.
    const libraryPresent = new Map<string, ImageLibraryFormat>();
    for (const [fileName, format] of importedLibraryFiles) {
      const parsed = parseLibraryAssetFileName(fileName);
      if (parsed) libraryPresent.set(parsed.id, format);
    }
    if (hasLibraryEntries && !libraryIndexEntry) {
      throw new ProjectIOError(400, "Image library archive entry missing index.json");
    }
    if (libraryIndexEntry) {
      const indexText = (await readStagedText(libraryIndexEntry)) ?? "";
      let rawIndex: unknown;
      try {
        rawIndex = JSON.parse(indexText);
      } catch {
        throw new ProjectIOError(400, "Invalid image library index.json");
      }
      if (!rawIndex || typeof rawIndex !== "object" || Array.isArray(rawIndex)) {
        throw new ProjectIOError(400, "Invalid image library index.json");
      }
      const sanitized: ImageLibraryIndex = sanitizeImportedImageLibraryIndex(rawIndex, libraryPresent);
      await fs.writeFile(libraryIndexEntry, `${JSON.stringify(sanitized, null, 2)}\n`, "utf8");
    }

    const preferences = await readStagedText(path.join(stagedExtrasDir, "preferences.json"));
    const deviceRegistry = await readStagedText(path.join(stagedExtrasDir, "device-registry.json"));
    const analogNames = await readStagedText(path.join(stagedExtrasDir, "analog-names.json"));

    if (targetFolder) {
      // The destination folder already exists (created by prepareFolderProject);
      // move the staged contents into it instead of renaming the directory.
      await moveDirectoryContents(stagedDieDir, dieDir);
      if (importedOverlays.size > 0) {
        await ensureDir(overlayDir);
        await moveDirectoryContents(stagedOverlayDir, overlayDir);
        overlayMoved = true;
      }
      if (libraryIndexEntry && libraryDir) {
        await ensureDir(libraryDir);
        await moveDirectoryContents(stagedLibraryDir, libraryDir);
        libraryMoved = true;
      }
      dieMoved = true;
    } else {
      await moveEntry(stagedDieDir, dieDir);
      dieMoved = true;
      if (importedOverlays.size > 0) {
        await ensureDir(path.join(dataRoot, "overlay-images"));
        await moveEntry(stagedOverlayDir, overlayDir);
        overlayMoved = true;
      }
      if (libraryIndexEntry && libraryDir) {
        await moveEntry(stagedLibraryDir, libraryDir);
        libraryMoved = true;
      }
    }
    await writeDieRecord(dataRoot, updatedMeta);

    // Archive the bundle's restored base original into the project image
    // library so an imported ZIP carries the same untouched base original it
    // was exported with. Best effort.
    if (restoredOriginalRelative && updatedMeta.originalPath) {
      try {
        const baseFinal = path.join(dieDir, "original", path.basename(updatedMeta.originalPath));
        if (await fileExists(baseFinal)) {
          await archiveImageToProjectLibrary(
            dataRoot,
            targetDieId,
            baseFinal,
            updatedMeta.originalFilename || path.basename(baseFinal)
          );
        }
      } catch (error) {
        console.warn(`[project-import] image library base archive skipped: ${(error as Error).message}`);
      }
    }
    // A project ZIP creates the same base-image record as an ordinary import.
    // Enqueue its complete base pyramid only after both data directories and metadata
    // have been atomically moved into their final locations.
    tileScheduler.enqueueBackground(updatedMeta);

    for (const manifest of reboundManifests) {
      const timer = setTimeout(() => {
        void preGenerateFullPyramid({ dataRoot, dieId: targetDieId, manifest }).catch((error) => {
          console.warn("Failed to pre-generate imported overlay tile pyramid", error);
        });
      }, 750);
      timer.unref?.();
    }

    return { dieId: targetDieId, preferences, deviceRegistry, analogNames };
  } catch (error) {
    if (targetFolder) {
      // Never delete the user's folder. Remove only the artefacts we moved in,
      // and unregister the shortcut so the half-created project disappears.
      if (dieMoved) await pruneProjectArtefacts(dieDir).catch(() => {});
      if (overlayMoved) await fs.rm(overlayDir, { recursive: true, force: true }).catch(() => {});
      if (libraryMoved && libraryDir) await fs.rm(libraryDir, { recursive: true, force: true }).catch(() => {});
      await unregisterFolderShortcutSafe(dataRoot, targetDieId);
    } else {
      if (dieMoved && dieDir) await fs.rm(dieDir, { recursive: true, force: true }).catch(() => {});
      if (overlayMoved && overlayDir) await fs.rm(overlayDir, { recursive: true, force: true }).catch(() => {});
      if (libraryMoved && !dieMoved && libraryDir) await fs.rm(libraryDir, { recursive: true, force: true }).catch(() => {});
    }
    if (error instanceof ZipStreamError) throw new ProjectIOError(400, error.message);
    throw error;
  } finally {
    await archive.close().catch(() => {});
    await fs.rm(stagingRoot, { recursive: true, force: true }).catch(() => {});
  }
}

/** Refresh a folder project's project.json marker from its record. */
async function syncFolderManifest(dieDir: string, record: DieRecord): Promise<void> {
  const manifestPath = path.join(dieDir, "project.json");
  let createdAt = record.createdAt;
  try {
    const parsed = JSON.parse(await fs.readFile(manifestPath, "utf8")) as { createdAt?: string };
    if (parsed?.createdAt) createdAt = parsed.createdAt;
  } catch {
    // fresh marker — use the record's createdAt
  }
  await writeJsonAtomic(
    manifestPath,
    {
      version: 1,
      id: record.id,
      name: record.name,
      createdAt,
      updatedAt: record.updatedAt
    }
  );
}

/**
 * Move a single path, falling back to copy+remove when the rename crosses
 * volumes (EXDEV). The application's data root and a user's project folder can
 * live on different drives (e.g. C: staging vs D: project), where rename fails.
 */
async function moveEntry(source: string, target: string): Promise<void> {
  try {
    await fs.rename(source, target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    // fs.cp preserves nested structure (files + directories).
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.cp(source, target, { recursive: true });
    await fs.rm(source, { recursive: true, force: true });
  }
}

/** Move every top-level entry of `from` into the existing directory `to`. */
async function moveDirectoryContents(from: string, to: string): Promise<void> {
  await ensureDir(to);
  const entries = await fs.readdir(from, { withFileTypes: true });
  for (const entry of entries) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    // A collision should never happen for a freshly prepared folder, but guard
    // anyway so we never silently overwrite an existing artefact.
    if (await fileExists(target)) {
      throw new ProjectIOError(409, `Target already contains ${entry.name}`);
    }
    await moveEntry(source, target);
  }
}

/** Remove the loose project artefacts we may have moved into a user folder. */
async function pruneProjectArtefacts(dieDir: string): Promise<void> {
  for (const artefact of ["metadata.json", "annotations.json", "spice_config.json", "analog-devices.json", "settings.json"]) {
    await fs.rm(path.join(dieDir, artefact), { force: true }).catch(() => {});
  }
  for (const dir of ["original", "tiles", "export", "comment-images", "overlay-images", "image-library", "image-workspace"]) {
    await fs.rm(path.join(dieDir, dir), { recursive: true, force: true }).catch(() => {});
  }
  // Leave project.json in place? No — the project was never created successfully.
  await fs.rm(path.join(dieDir, "project.json"), { force: true }).catch(() => {});
}

async function unregisterFolderShortcutSafe(dataRoot: string, dieId: string): Promise<void> {
  await unregisterFolderShortcut(dataRoot, dieId).catch(() => {});
}

// ═════════════════════════════════════════════════════════════════════
// Express router
// ═════════════════════════════════════════════════════════════════════

export function createProjectIORouter(config: {
  dataRoot: string;
  tileScheduler: ReturnType<typeof createTileScheduler>;
}) {
  const router = Router();
  const upload = multer({
    dest: path.join(config.dataRoot, "tmp"),
    // Store multipart data on disk. The extractor processes the ZIP sequentially,
    // so full exports with multi-gigabyte images do not have to fit in memory.
    limits: { fileSize: MAX_PROJECT_ARCHIVE_BYTES }
  });

  // ─── Export ─────────────────────────────────────────────────────
  // Write ZIP to a temp file, then serve via response.download.
  // This avoids issues with Express v5 streaming + archiver piping.

  router.post(
    "/api/dies/:dieId/export-project",
    async (request, response, next) => {
      const dieId = request.params.dieId;
      const tempDir = path.join(config.dataRoot, "tmp");
      const tempPath = path.join(tempDir, `export-${dieId}-${Date.now()}.zip`);
      try {
        const { archive, filename } = await queueExport(
          config.dataRoot,
          dieId,
          request.body ?? {}
        );

        await fs.mkdir(tempDir, { recursive: true });
        const writeStream = createWriteStream(tempPath);

        archive.pipe(writeStream);

        await new Promise<void>((resolve, reject) => {
          archive.on("error", reject);
          writeStream.on("finish", resolve);
          writeStream.on("error", reject);
          archive.finalize();
        });

        // Serve file with explicit streaming (avoid download/attachment issues)
        const stat = await fs.stat(tempPath);
        response.writeHead(200, {
          "Content-Type": "application/zip",
          "Content-Length": stat.size,
          "Access-Control-Allow-Origin": "*",
          // HTTP header values are Latin-1; percent-encode so Unicode project
          // names survive to the browser's download filename.
          "X-Filename": encodeURIComponent(filename)
        });

        const readStream = createReadStream(tempPath);
        await new Promise<void>((resolve, reject) => {
          readStream.pipe(response);
          readStream.on("end", resolve);
          readStream.on("error", reject);
        });

        await fs.rm(tempPath, { force: true }).catch(() => {});
      } catch (error) {
        await fs.rm(tempPath, { force: true }).catch(() => {});
        console.error(`[export:${dieId}] failed:`, error);
        if (!response.headersSent) next(error);
      }
    }
  );

  // ─── Rename ─────────────────────────────────────────────────────

  router.put(
    "/api/dies/:dieId/rename",
    async (request, response, next) => {
      try {
        const { dieId } = request.params;
        const newName: string | undefined = request.body?.name;
        if (!newName || !newName.trim()) {
          response.status(400).json({ error: "Name is required" });
          return;
        }

        const record = await readDieRecord(config.dataRoot, dieId);
        const updated: DieRecord = {
          ...record,
          name: newName.trim(),
          updatedAt: new Date().toISOString()
        };
        await writeDieRecord(config.dataRoot, updated);
        response.json({ ok: true, name: updated.name });
      } catch (error) {
        next(error);
      }
    }
  );

  // ─── Import ─────────────────────────────────────────────────────

  router.post(
    "/api/dies/import-project",
    upload.single("file"),
    async (request, response, next) => {
      const filePath = request.file?.path;
      try {
        if (!request.file) {
          response.status(400).json({ error: "No ZIP file provided" });
          return;
        }

        const renameTo =
          typeof request.query.name === "string"
            ? request.query.name.trim() || undefined
            : undefined;

        const rawFolder =
          typeof request.query.folder === "string"
            ? request.query.folder
            : typeof request.body?.targetFolder === "string"
              ? request.body.targetFolder
              : undefined;
        const targetFolder = rawFolder?.trim() || undefined;

        const result = await handleImport(
          config.dataRoot,
          config.tileScheduler,
          request.file.path,
          renameTo,
          targetFolder
        );
        await fs.rm(request.file.path, { force: true });

        response.json({
          ok: true,
          dieId: result.dieId,
          preferences: result.preferences,
          deviceRegistry: result.deviceRegistry,
          analogNames: result.analogNames
        });
      } catch (error) {
        if (filePath) await fs.rm(filePath, { force: true }).catch(() => {});

        const folderStatus = (error as { status?: number }).status;
        if (
          !(error instanceof ProjectIOError) &&
          (folderStatus === 400 || folderStatus === 409)
        ) {
          response.status(folderStatus).json({
            error: (error as { code?: string }).code ?? "folder_error",
            message: (error as Error).message
          });
          return;
        }
        if (error instanceof ProjectIOError) {
          let parsed: unknown;
          try {
            parsed = JSON.parse(error.message);
          } catch {
            parsed = { error: error.message };
          }
          response.status(error.status).json(parsed);
          return;
        }
        next(error);
      }
    }
  );

  return router;
}
