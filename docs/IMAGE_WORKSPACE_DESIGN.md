# Image Library & Image Workspace — Design (Gate 6 + Gate 7)

Status: implementation baseline for Gate 6 (Image Library) and Gate 7 (Image Workspace).
Scope keeps the existing DIE base-image model: an image is never a DIE by itself.

## 1. Goals

- A standalone image store for untouched originals, with metadata, thumbnails, dedup,
  search, collections and safe deletion.
- A deterministic composite preview for library cards (base image + every overlay layer).
- Full project portability: project-scoped image assets and project settings travel in the ZIP.
- A unified `/workspace` page for non-destructive registration and photo stitching.
- Recorded limits, progress, cancellation, reproducible fixtures and measured accuracy.

Non-goals: replacing DIE projects with image-only projects, editing originals, Gate 9 RBAC.

## 2. Storage Layout

Two isolated scopes. The same bytes may exist in both scopes; dedup never crosses scopes.

```
<dataRoot>/
  image-library/                    # global scope
    index.json
    <sha256>.<ext>                  # original, untouched
    <sha256>.thumb.jpg              # derivative, max edge 320
    <sha256>.preview.jpg            # derivative, max edge 1024

<projectDir>/image-library/         # project scope (managed: <dataRoot>/dies/<id>/,
                                    # folder: <projectDir>/ — the same directory as metadata.json)
  index.json
  <sha256>.<ext>
  <sha256>.thumb.jpg
  <sha256>.preview.jpg
```

- `projectDir` is resolved through `resolveProjectDir()` so managed and folder projects behave
  identically. The project `image-library/` directory is the ZIP unit of portability.
- Asset id inside a scope is the bare lowercase SHA-256 of the original file bytes.
  Format is detected from decoded content (PNG/JPEG/WebP/TIFF/QOI; BMP normalized to PNG),
  never trusted from the extension. The stored file extension follows the detected format.
- Supported formats: PNG, JPEG, WebP, TIFF, QOI. BMP is accepted at upload and archived as PNG.
- `index.json`:

```json
{
  "version": 1,
  "collections": [{ "id": "all", "name": "All", "createdAt": "..." }],
  "assets": [{
    "id": "<sha256>",
    "name": "photo",
    "originalFilename": "photo.png",
    "format": "png",
    "width": 4096,
    "height": 3072,
    "size": 123456,
    "createdAt": "...",
    "updatedAt": "...",
    "collections": ["all"]
  }]
}
```

- Missing files are dropped from listings instead of returning broken records.
- Deletion removes only the scope's original + derivatives + index entry. It never touches
  DIE tiles or the other scope.
- Safe delete: project-scope assets referenced by a project overlay source or the project
  base original (hash match) return `409 dependency_in_use` with the references.
  Global-scope assets referenced by a saved workspace session return `409` unless the
  session is changed first.

## 3. API

Global (auth required except public GET image bytes):

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/image-library` | list; `q`, `format`, `collection`, `sort=name\|createdAt\|size\|width`, `order`, `limit`, `offset` |
| POST | `/api/image-library/upload` | multipart `file`; optional `name`, `collection`; returns 201 asset or 200 duplicate |
| GET | `/api/image-library/:id/thumbnail` | cached JPEG, max edge 320 (public GET) |
| GET | `/api/image-library/:id/preview` | cached JPEG, max edge 1024 (public GET) |
| GET | `/api/image-library/:id/original` | untouched original bytes (public GET) |
| GET | `/api/image-library/:id/usage` | references from workspace sessions |
| PATCH | `/api/image-library/:id` | rename / collection membership |
| DELETE | `/api/image-library/:id` | safe delete with dependency check |
| GET/POST/DELETE | `/api/image-library/collections` | list / create / delete (delete removes membership only) |

Project scope mirrors the same under `/api/dies/:dieId/image-library...`. Project list adds
`usage` entries with `{ kind: "base" | "overlay", sourceId }` plus overlay count, and shows the
project's own asset list only. Both scopes return `{ images, total }` for the list call.

No new WebSocket event is introduced in Gate 6: image-library mutations are ordinary HTTP
calls and the UI invalidates its query cache locally after each mutation. No new auth or role
model is introduced either (RBAC for library mutations is deferred to Gate 9).

## 4. Composite Preview Policy

`ensureDiePreview()` produces one deterministic JPEG for a DIE card and for `GET /api/dies/:id/image`.

- Canvas: base original at its native size (`record.levels[record.maxZoomLevel]`) union the
  native dimensions of all overlay sources. Never the 40000² work area and never the legacy
  record warning `40000`.
- Visibility order: base first (bottom), then overlay manifests sorted by `createdAt` ascending,
  then `id` ascending; legacy flat overlay files are appended sorted by filename ascending.
- Placement: every source is placed at `(0, 0)` at its native dimensions, uniformly scaled into
  the preview box (max edge 512; output rounded, minimum 1 px).
- Background: opaque `{ r:18, g:18, b:20 }`. Opaque sources are processed through the cached
  4096 JPEG preview; alpha sources through a cached alpha-preserving PNG (max edge 1024);
  QOI sources are decoded through the shared QOI reader first.
- Cache key: SHA-1 of `{ dieId, canvasWidth, canvasHeight, basePath/basename+mtime+size,
  overlays:[id, updatedAt, width, height, hasAlpha, tileFormat, originalBasename], legacy:[name,
  mtime, size] , previewMaxEdge, policyVersion }`. Stored as
  `<projectDir>/previews/die-<hash>.<edge>.jpg`. A change to any input yields a new key;
  stale cache files for the die are removed best-effort after a successful render.
- Empty DIE with no base and no overlays returns 404 from `/image` (card falls back to nothing).
- The cache key includes a `PREVIEW_POLICY_VERSION` constant so a policy change invalidates old files.

## 5. DIE & ZIP Compatibility

- Overlay upload (`importOverlayImage`) archives the untouched upload into the project image
  library after the overlay import succeeds (best effort, never fails the overlay upload).
- Project import (base original) archives the base original into the project image library
  after the move into the final project directory.
- `POST /api/dies/:dieId/overlay-images/from-library` `{ assetId, scope, name? }` copies a
  library original into the overlay pipeline under a new source id. No new DIE is created and
  the base image model is unchanged. Overlay manifests gain optional `libraryAssetId`.
- `ensureDiePreview` is used by `/api/dies/:dieId/image`, so ThumbCard shows the composite.
- ZIP light/full export additions:
  - `settings.json` (project-scope settings document, if present) — single entry.
  - `image-library/index.json` and `image-library/<id>.<ext>` — originals and index only;
    derivatives and thumbnails are excluded (regenerated lazily).
- ZIP import:
  - `settings.json` extracted to the project directory (single-entry whitelist, size capped).
  - `image-library/` staged under the import temp root, filenames strictly validated
    (`^[a-f0-9]{64}\.(png|jpg|webp|tif|qoi)$` and `index.json`), then moved into the project
    `image-library/` directory. `index.json` is revalidated (version, arrays, ids/formats) and
    rewritten; entries without a matching extracted original are dropped.
  - Existing archive traversal guards and the unknown-top-level ignore rule stay intact.
- Legacy projects without these entries import exactly as before.

## 6. Image Library UI (Gate 6)

- `/images` route ("Images" tab in TopBar, `Shift+6`), lazy-loaded; works without a project
  for the global scope and with `?die=` for the project scope.
- Layout: scope switch (Global / current project), search, format filter, collection filter,
  sort, upload dropzone, card grid (thumbnail, name, dimensions, size, format badge, usage badge,
  collection chips, actions: preview, rename/collection, download, delete).
- Picker dialog (`ImageLibraryPickerDialog`) opened from the Die Viewer overlay panel: lists
  both scopes, uploads into the library, inserts selected assets through
  `/overlay-images/from-library`.
- ThumbCard improvements: composite preview `GET /api/dies/:id/image?v=<updatedAt>` for all
  DIEs, online presence dots from the existing `useOnlineUsers` store (no RBAC changes),
  and deterministic cache-busting query.
- Light/Dark tokens only; compact engineering styling; no mock data, no dead buttons.

## 7. Image Workspace (Gate 7)

### 7.1 Route and model

- `/workspace` route ("Workspace" tab, lazy-loaded), project required (`?die=`); without a
  project it shows a chooser pointing at the Library.
- Modes: `registration` and `stitch` (Paint deferred — not needed for the accepted flows).
- Sources: assets from global + project image library, addressed as `{ scope, assetId, sha256 }`.
- A saved session (`<projectDir>/image-workspace/sessions.json`, ZIP-exported like settings) is:

```json
{
  "version": 1,
  "sessions": [{
    "id": "ws-<12hex>",
    "name": "Deadbug top-left",
    "mode": "registration",
    "createdAt": "...",
    "updatedAt": "...",
    "sources": [
      { "id": "src-a", "scope": "project", "assetId": "<sha>", "sha256": "<sha>", "name": "a.png" },
      { "id": "src-b", "scope": "global",  "assetId": "<sha>", "sha256": "<sha>", "name": "b.png" }
    ],
    "referenceId": "src-a",
    "moveId": "src-b",
    "transform": { "dx": 0, "dy": 0, "rotationDeg": 0, "scale": 1, "pivotX": 0, "pivotY": 0, "flipX": false, "flipY": false },
    "controlPoints": [{ "id": "cp-...", "ref": { "x": 10, "y": 20 }, "move": { "x": 12, "y": 18 } }],
    "method": "manual | control-points | auto",
    "auto": { "method": "phase-translation+angle-scale-search", "params": {} },
    "stitch": { "layout": "row | col | manual", "featherPx": 32, "outputMaxEdge": 8192, "background": "#121214" },
    "history": ["..."]
  }]
}
```

- Transform math (shared module `shared/src/imageWorkspace.ts`, pure functions, reused by
  backend and frontend): `applyTransform(point, transform, imageCenter)`:
  1. translate by `(-pivotX, -pivotY)`,
  2. optional mirror (`flipX`/`flipY`) around pivot,
  3. rotate `rotationDeg` clockwise (screen y down),
  4. uniform scale,
  5. translate by `(pivotX + dx, pivotY + dy)`.
  Pivot defaults to the moving image centre; numeric dx/dy, rotation, scale are stored as
  numbers, never pixels-only at one zoom.
- Nudge: arrow keys ±1 px, Shift+arrow ±10 px, applied to `dx`/`dy` through the same history.
- History: bounded (100) inverse-action stack per session in memory; Undo/Redo buttons.
- Comparison modes: `overlay` (moving image with configurable opacity over reference),
  `side-by-side`, `difference` (50% gray + absolute luminance difference), `blend` slider.
- Control-point fitting: at least 1 pair → translation; 2 pairs → translation + rotation + scale
  (closed-form similarity from complex numbers); ≥3 pairs → least-squares Procrustes (Umeyama
  without reflection), residual RMS shown. Pivot is set to the reference centroid.
- Automatic registration research (`backend/src/imageRegistration.ts`):
  - Inputs downscaled to grayscale ≤ 512 px, normalized (zero mean, unit variance).
  - Stage 1: integer translation via normalized cross-correlation over the overlap region using
    a coarse-to-fine pyramid (factor 4, then refine at factor 1). Reproducible, deterministic.
  - Stage 2: angle search `-10°..10°` step `0.5°` and scale search `0.98..1.02` step `0.01`
    evaluated by NCC on translated images; best candidate refined with step 0.1° / 0.002.
  - Output: `{ dx, dy, rotationDeg, scale, score, method, params, elapsedMs }`.
  - Reported metrics: score in [-1, 1], max error measured on fixture in report.
  - If score < 0.2 the response marks `lowConfidence: true`; the UI shows it, never auto-applies.
- Applying a registration creates a new **project** library asset (rendered derivative, PNG/JPEG)
  named `<name>.registered.png`; originals are untouched. The die/project base image is not
  replaced.
- Rendering: client preview on an HTML canvas (max preview edge 2048, downscaled sources);
  exact full-resolution render happens on the server when saving/stitching.

### 7.2 Stitch (non-destructive, adapted from contributor `stitchRender`)

- Inputs: ordered list of project/global library assets with optional per-input transform.
- Layout: `row` (left→right with overlap from transforms), `col` (top→bottom), `manual`
  (explicit positions from the session transforms).
- Blend: feather over the overlap region (linear ramp, `featherPx`), background fill.
- Output limits: max inputs 32, max source edge 16384, max output pixels 64 MP, max output
  edge 8192 (session-configurable below the cap); inputs larger than 4096 are read via their
  cached 4096 preview unless `fullResolution` is explicitly requested and within limits.
- Server job model (mirrors import jobs): `POST /api/dies/:dieId/image-workspace/stitch`
  returns `{ jobId }`; `GET .../stitch/:jobId` returns `{ status, phase, progress, message,
  resultAssetId?, error? }`; `DELETE .../stitch/:jobId` sets cancel and stops between
  inputs/rows. Jobs use bounded concurrency (1 per project) and a temp output file renamed
  into the project image library on success.
- Stitch output is archived into the **project** image library (never a new DIE).
- Saved sessions: `GET/PUT /api/dies/:dieId/image-workspace/sessions`, `DELETE .../sessions/:id`.
- Rendering/save endpoint: `POST /api/dies/:dieId/image-workspace/render` renders the moving
  source with the stored transform into a project library asset (registration result).

### 7.3 Surface

- Left rail: source lists (global/project), session list (new/rename/delete), mode switch.
- Center: canvas with pan/zoom, checkerboard/dark backdrop, reference + moving layers,
  control-point markers, comparison mode toolbar, opacity slider.
- Right panel: numeric dx/dy, rotation, uniform scale, pivot, flip toggles, nudge buttons,
  fit-to-reference, inverse, reset; control-points table with Fit button; Auto-register button
  with progress and metrics; stitch layout/feather/output controls; Save session,
  Save registered copy, Run stitch with progress bar + Cancel.
- All controls use Light/Dark tokens; keyboard: arrows nudge, `Ctrl+Z` / `Ctrl+Shift+Z`.

## 8. Limits, Errors, Teardown

- Upload cap: existing multer limits + reject unsupported formats with 400; corrupt files are
  never archived.
- All library ids validated (`^[a-f0-9]{64}$`); all file paths resolved under their scope root
  with prefix checks; project id validated by existing `SAFE_ID` style.
- Jobs: in-memory registry bounded (max 50 retained per process, completed entries pruned
  after 10 minutes), temp files removed in `finally`, cancel flag checked between units.
- Backend build: `npm run build -w backend`; frontend typecheck:
  `npx tsc --noEmit -p frontend/tsconfig.json`.

## 9. Fixtures, Accuracy and Performance Plan

- `backend/src/imageLibrary.test.ts`: formats (PNG/JPEG/WebP/TIFF/QOI/BMP), dedup in one scope,
  isolation between scopes, thumbnails, collections/search/sort, usage, dependency delete,
  upload caps, API route flow (list/upload/thumbnail/original/patch/delete).
- `backend/src/diePreview.test.ts`: deterministic order, base+alpha+legacy composite, cache hit
  and invalidation after overlay add/delete/rename, empty die returns null.
- `backend/src/projectIO.test.ts` additions: settings.json round-trip, project image-library
  round-trip, unsafe entry rejection, legacy ZIP still imports.
- `backend/src/imageRegistration.test.ts`: synthetic fixture 640×480 with known
  `dx=+13.4, dy=-7.2, rotation=2.5°, scale=1.015`, measured error thresholds (translation
  ≤ 1.0 px, rotation ≤ 0.5°, scale ≤ 0.01), determinism, low-confidence path, timing recorded.
- `backend/src/imageStitch.test.ts`: fixture pair stitched in row layout → exact dimensions,
  feather continuity, limits rejection, cancel path, output archived in project library.
- Frontend tests: API client URL/params, workspace transform math/undo, control-point fit,
  picker/dialog component smoke, i18n parity tests in Gate 8.
- Benchmarks (recorded in `docs/gate7-image-workspace-report.md`): registration time/memory on
  512-px downsample, stitch time for two 2048×1536 inputs, thumbnail cache hit vs miss.
- Reproducible demo fixtures generated under `testdata/performance/.out/` (gitignored).

## 10. Gate 8 i18n (outline)

- `i18next` + `react-i18next` (confirmed compatible with React 18/Vite). Namespaced dictionaries
  under `frontend/src/i18n/<lang>/<namespace>.json`; EN fallback, RU full dictionary; typed keys
  generated from the EN namespace via `module augmentation`; interpolation + plurals; missing-key
  detection in dev/test; language persisted in user settings/localStorage and switchable live;
  exported/imported settings stay compatible (language is a user preference, not a project key).
- Full EN/RU coverage of all visible UI including Gates 5–7; technical identifiers (file formats,
  field names, API names, shortcuts) stay literal.
