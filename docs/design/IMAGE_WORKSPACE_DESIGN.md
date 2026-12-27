# Image Library & Image Workspace — Design and Implementation (Gates 6–7)

Status: implemented baseline for Gate 6 (Image Library) and Gate 7 (Image Workspace).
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

<projectDir>/image-workspace/
  sessions.json                     # saved Registration / Stitch sessions
```

- `projectDir` is resolved through `resolveProjectDir()` so managed and folder projects behave
  identically. The project `image-library/` directory is the ZIP unit of portability.
- Asset id inside a scope is the bare lowercase SHA-256 of the original file bytes.
  Format is detected from decoded content (PNG/JPEG/WebP/TIFF/QOI; BMP normalized to PNG),
  never trusted from the extension. The stored file extension follows the detected format.
- Supported formats: PNG, JPEG, WebP, TIFF, QOI. BMP is accepted at upload and archived as PNG.
- `index.json`: `{ version: 1, collections: [...], assets: [...] }`. The built-in `all`
  collection always exists; every asset belongs to it. Missing original files are dropped from
  listings instead of returning broken records.
- Deletion removes only the scope's original + derivatives + index entry; it never touches DIE
  tiles or the other scope. Safe delete blocks project-scope assets referenced by a project
  overlay source or the project base original (`409 dependency_in_use` with references), and
  blocks global-scope assets referenced by a saved workspace session.

## 3. Image Library API

Global router mounted at `/api/image-library`; project mirror at
`/api/dies/:dieId/image-library` (same handler factory).

| Method | Path | Purpose |
|---|---|---|
| GET | `/` | list; `q`, `format`, `collection`, `sort=name\|createdAt\|size\|width\|height`, `order=asc\|desc`, `limit`, `offset`; returns `{ images, total, limit, offset, collections }` |
| POST | `/upload` | multipart `file`, optional `name`, repeated `collections`; 201 new or 200 duplicate |
| GET | `/collections` | list collections |
| POST | `/collections` | create `{ name }` |
| DELETE | `/collections/:collectionId` | delete custom collection (removes membership only) |
| GET | `/:assetId` | asset detail |
| PATCH | `/:assetId` | rename and/or set collection membership |
| DELETE | `/:assetId` | safe delete; `409 { error: "dependency_in_use", usage }` when referenced |
| GET | `/:assetId/usage` | reference list |
| GET | `/:assetId/thumbnail` | public GET cached JPEG max edge 320 |
| GET | `/:assetId/preview` | public GET cached JPEG max edge 1024 |
| GET | `/:assetId/original` | public GET untouched original bytes |

- Auth: list, uploads and all mutations require authentication; only the three public GET
  routes are allowlisted in `backend/src/app.ts` (`path.startsWith("/image-library/")` plus a
  strict suffix check so the list route stays auth-protected).
- Project list responses add `usage` per asset; usage refs are
  `{ kind: "base" | "overlay" | "workspace", dieId?, dieName?, sessionId?, label?, sourceId? }`.
- Global-scope workspace session references block delete; a global asset used by a project
  overlay does not block delete (the project library holds its own archived copy).
- No new WebSocket event is introduced: image-library mutations are ordinary HTTP calls and
  the UI invalidates its query cache locally after each mutation. RBAC is deferred to Gate 9.

## 4. Composite Preview Policy

`ensureDiePreview()` produces one deterministic JPEG for a DIE card and for
`GET /api/dies/:id/image`.

- Canvas: base original at native size (`record.levels[record.maxZoomLevel]`) union the native
  dimensions of all overlay sources. Never the 40000² work area and never legacy 40000 warnings.
- Visibility order: base first (bottom), then overlay manifests sorted by `createdAt` ascending,
  then `id` ascending; legacy flat overlay files are appended last sorted by filename ascending.
- Placement: every source at `(0, 0)` at native dimensions, uniformly scaled into the preview box
  (max edge 512, output rounded, minimum 1 px), background opaque `{ r: 18, g: 18, b: 20 }`.
- Opaque sources use the cached 4096 JPEG preview; alpha sources use a cached alpha-preserving
  PNG (max edge 1024); QOI sources decode through the shared QOI reader first.
- Cache key includes die id, canvas dimensions, base basename/mtime/size, each overlay's
  id/updatedAt/dims/alpha/tileFormat/original basename, legacy names/mtimes/sizes, preview edge
  and `PREVIEW_POLICY_VERSION`. Stored as `<projectDir>/previews/die-<hash>.<edge>.jpg`;
  stale `die-*.512.jpg` cache files are pruned best-effort after a successful render.
- Empty DIE with no base and no overlays returns 404 from `/image`.

## 5. DIE & ZIP Compatibility

- Overlay upload (`importOverlayImage`) archives the untouched upload into the project image
  library after the overlay import succeeds (best effort, never fails the overlay upload) and
  records optional `libraryAssetId` on the overlay manifest.
- `POST /api/dies/:dieId/overlay-images/from-library` `{ assetId, scope, name? }` copies a
  library original into the overlay pipeline under a new source id. No new DIE is created and
  the base image model is unchanged.
- Project import archives the base original into the project image library after the move.
- `ensureDiePreview` is used by `/api/dies/:dieId/image`, so ThumbCard shows the composite.
- ZIP export additions:
  - `settings.json` (project-scope settings document, if present) — single entry.
  - `image-library/index.json` and `image-library/<id>.<ext>` — originals and index only;
    derivatives and thumbnails are excluded and regenerated lazily.
  - `image-workspace/sessions.json` — validated and rewritten as `{ version: 1, sessions:
    [valid-id sessions...] }` (only `ws-<12hex>` ids, bounded count).
- ZIP import:
  - `settings.json` extracted to the project directory (single-entry whitelist, size capped).
  - `image-library/` staged under the import temp root, filenames strictly validated
    (`^[a-f0-9]{64}\.(png|jpg|webp|tif|qoi)$` and `index.json`), then moved into the project
    `image-library/`; `index.json` is revalidated and rewritten, entries without a matching
    original are dropped, orphans are dropped, and failure rolls back/prues the partial move.
  - `image-workspace/sessions.json` extracted to the exact entry path, validated after
    extraction, fails closed with 400 on invalid content, and is pruned on rollback.
- Legacy projects without these entries import exactly as before; existing traversal guards
  and the unknown-top-level ignore rule stay intact.

## 6. Frontend — Image Library UI (Gate 6)

- `/images` route ("Images" tab, `Shift+6`), lazy-loaded; works without a project for the global
  scope and with `?die=` for the project scope.
- Scope switch, debounced search, format/collection filters, sort/order, load-more, multi-file
  upload + drag/drop, card grid (thumbnail, format/used chips, dimensions, size, original
  filename), detail modal (preview, metadata, sha256, download, rename, delete with 409 usage,
  collection membership), and collection create/delete via existing dialogs.
- Overlay picker dialog (`ImageLibraryPickerDialog`) wired into the Die Viewer overlay panel:
  project/global switch + search; inserting calls `insertOverlayFromLibrary`.
- ThumbCard uses `/api/dies/:id/image?v=<updatedAt>` for every DIE plus presence dots derived
  from the existing WS presence store (no RBAC changes).

## 7. Image Workspace (Gate 7)

### 7.1 Route and session model

- `/workspace` route ("Workspace" tab, lazy-loaded, `Shift+7`), project required (`?die=`);
  without a project it shows a chooser pointing at the Library.
- Modes: `registration` and `stitch`. Paint is not built.
- Sources address library assets as `{ id, scope: "global"|"project", assetId, sha256, name,
  width?, height?, format? }`. Originals are never modified; no new DIE is created.
- Saved sessions live in `<projectDir>/image-workspace/sessions.json`:

```json
{
  "version": 1,
  "sessions": [{
    "id": "ws-<12hex>",
    "name": "Deadbug top-left",
    "mode": "registration | stitch",
    "createdAt": "ISO",
    "updatedAt": "ISO",
    "sources": [{ "id": "src-a", "scope": "project", "assetId": "<sha>", "sha256": "<sha>",
                  "name": "a.png", "width": 640, "height": 480, "format": "png" }],
    "referenceId": "src-a",
    "moveId": "src-b",
    "transform": { "dx": 0, "dy": 0, "rotationDeg": 0, "scale": 1,
                   "pivotX": 0, "pivotY": 0, "flipX": false, "flipY": false },
    "controlPoints": [{ "id": "cp-1", "ref": { "x": 10, "y": 20 }, "move": { "x": 12, "y": 18 } }],
    "method": "manual | control-points | auto",
    "auto": { "method": "ncc-coarse-to-fine", "params": {}, "dx": 0, "dy": 0,
              "rotationDeg": 0, "scale": 1, "score": 0.99,
              "lowConfidence": false, "elapsedMs": 260 },
    "stitch": { "layout": "row | col | manual", "overlapPx": 0, "featherPx": 32,
                "outputMaxEdge": 32768, "background": "#121214", "fullResolution": false,
                "items": [{ "sourceId": "src-a", "transform": { "...": "WorkspaceTransform" } }] },
    "history": []
  }]
}
```

- Sessions are sanitized on write/read: id regex `^ws-[a-f0-9]{12}$`, max 100 sessions, max 32
  sources, max 512 control points, max 100 history entries, transforms normalized through
  `normalizeTransform` (scale clamped `0.05..20`, non-finite fields defaulted).
- `GET /api/dies/:dieId/image-workspace/sessions` returns `{ version: 1, sessions }`.
- `PUT /api/dies/:dieId/image-workspace/sessions` accepts `{ session }` (or a bare session),
  returns `{ session }`; upsert by id preserves `createdAt`, assigns `ws-<12hex>` when missing,
  and returns 400 `too_many_sessions` at the limit.
- `DELETE .../sessions/:sessionId` returns `{ ok: true }`, or 404 `session_not_found` if absent.
- `POST .../register` accepts `{ session }` (or a session body) or explicit
  `{ reference: { scope, assetId }, moving: { scope, assetId } }`; returns `{ result:
  WorkspaceAutoResult }` with native-resolution `dx/dy`, `rotationDeg`, `scale`, `score`,
  `method`, `params` (including `workingScale` and `pivot` in reference pixel coordinates),
  `lowConfidence`, `elapsedMs`, plus top-level `referenceWidth`, `referenceHeight`,
  `movingWidth`, `movingHeight`; `params` carry `workingScale` and native `pivot`.
- `POST .../render` accepts `{ session }` or `{ sessionId }`; renders the moving source with the
  stored transform into a new **project** library asset `<baseName>.registered.png` (PNG with
  transparent canvas bounds shifted by `floor(minX/Y)`), returns 201
  `{ ok: true, asset: { id, name, width, height }, width, height }`. Originals and the DIE base
  image are never replaced. Rejects output exceeding 32768 edge / 160 MP, source > 16384 edge
  (`source_too_large`), or a missing moving source (`missing_source`). The UI result banner can
  optionally pass a registered result to `POST /api/dies/:dieId/overlay-images/from-library`
  to add it as a new Die Viewer overlay source without changing originals.
- `POST .../stitch` accepts `{ session }` or `{ sessionId }`; returns 202
  `{ jobId: "st-<16hex>", status: "queued" }`. Fails fast with 400 `no_sources` or
  `too_many_sources`.
- `GET .../stitch/:jobId` returns the job view directly:
  `{ jobId, status: "queued"|"running"|"done"|"error"|"cancelled", phase, progress, message,
  resultAssetId?, error?, width?, height?, elapsedMs? }`; 404 `job_not_found`.
- `DELETE .../stitch/:jobId` sets the cancel flag (queued jobs become cancelled immediately) and
  returns `{ ok: true }`, or 404 `job_not_found`.
- Error bodies are `{ error: "code", message: "text" }`; validation errors are 400, missing
  project/asset/session/job are 404.

### 7.2 Transform convention (shared/src/imageWorkspace.ts)

The transform is a pure similarity transform mapping **moving image coordinates into
reference/output coordinates**:

```
F = diag(flipX ? -1 : 1, flipY ? -1 : 1)
T(p) = R(theta) * F * scale * (p - pivot) + pivot + (dx, dy)
```

with screen coordinates (y down) and pixel centres at `(i + 0.5, j + 0.5)`. The renderer walks
output pixel centres `p_out` and samples the moving image at `T^-1(p_out)` with premultiplied
bilinear filtering; transparent pixels leave the destination unchanged. `transformMatrix` exposes
the same affine as `x' = a x + b y + e`, `y' = c x + d y + f`; `invertTransform` inverts it,
normalizing flips into `flipX` when the determinant is negative; `transformBounds` returns the
axis-aligned bounds of the transformed image rect.

- Pivot defaults to the **moving image centre**, stored numerically in `pivotX/pivotY`.
- Nudge: arrow keys `±1 px`, Shift+arrow `±10 px`, applied to `dx/dy` through the same history.
- History: bounded 100-entry inverse-action stack per session in memory; Undo/Redo buttons and
  `Ctrl+Z` / `Ctrl+Shift+Z` / `Ctrl+Y`; a new branch clears redo.
- Comparison modes: overlay (configurable opacity), side-by-side, difference (|Δ luminance| over
  the composite background), and an opacity/blend slider. Preview canvas uses max edge 2048
  downscaled sources; the server renders exact full resolution on save/stitch.
- Control-point fit (`fitTransformFromControlPoints`, moving → reference):
  - 1 pair → translation only: `dx = ref.x - move.x`, `dy = ref.y - move.y`, `rotationDeg = 0`,
    `scale = 1`, pivot = the moving pair.
  - 2 pairs → exact similarity (rotation, uniform scale, translation) from the closed-form
    complex ratio; pivot = moving centroid; `dx/dy` = reference centroid − moving centroid.
  - ≥3 pairs → least-squares Procrustes (Umeyama without reflection); pivot = moving centroid;
    `dx/dy` = reference centroid − moving centroid; RMS residual is computed as
    `sqrt(mean(|T(move_i) - ref_i|^2))` over the fitted pairs.
  - Non-finite pairs are ignored; no valid pairs returns `null`.
  - Fixture geometry: `moving(q) = reference(T(q))`; NCC scores `reference(T(q))` against
    `moving(q)`. A translation stage calls `nccIntegerShift(move, ref, ox, oy)` so positive
    `dx/dy` move the moving image toward the reference.

### 7.3 Automatic registration (backend/src/imageRegistration.ts)

- Deterministic, server-side, no native dependency beyond `sharp` and the shared QOI reader.
- Inputs loaded as grayscale at a common `registrationScale` (max edge 512 by default, using the
  largest of reference/moving dimensions; returned `dx/dy` and pivot are converted back to
  native pixel coordinates with `1 / scale`).
- Stage 1 — translation pyramid at factors 8, 4, 2, 1: integer-shift NCC over the overlap with a
  minimum-overlap floor, bounded coarse radius first (≤48 px), then ±3 px refinement.
- Stage 2 — coarse angle/scale grid at quarter resolution: angle `-10°..10°` step `0.5°`, scale
  `0.98..1.02` step `0.01`; best candidate refined at half resolution with angle step `0.1°`
  (then `0.03°`), scale step `0.002` (then `0.0005`), and translation sweeps `±2 px` step
  `0.25 px` (then `±0.4 px` step `0.1 px`).
- Final polish at working resolution: angle `±0.08°` step `0.02°`, scale `±0.002` step `0.0005`,
  `dx/dy` `±0.3 px` step `0.05 px`, repeated sweeps.
- Output: `{ dx, dy, rotationDeg, scale, score, method: "ncc-coarse-to-fine", params,
  lowConfidence, elapsedMs }`, `normalizeAngle` to `(-180, 180]`. Score is NCC in `[-1, 1]`;
  `lowConfidence` is `score < 0.2` (configurable) and the UI shows it without auto-applying.
- Reading dimensions supports QOI headers and `sharp` metadata; corrupt/unsupported input throws
  a typed error rather than returning a sample transform.
- Measured accuracy on the synthetic 640×480 fixture with truth `dx=+13.4, dy=-7.2, 2.5°,
  scale=1.015`: dx `+13.4375` (error +0.0375 px), dy `-7.25` (error -0.05 px), rotation `2.5°`
  (0° error), scale `1.0155` (+0.0005), score `0.99869`, all five runs identical, median 260 ms
  (win32 x64, Node 24.22.3). Reproduce with `testdata/performance/gate7-workspace-bench.mjs`.

### 7.4 Stitch (non-destructive, adapted from contributor F044 `stitchRender` concept)

- Shared config/geometry in `shared/src/imageWorkspace.ts` (`normalizeStitchConfig`,
  `computeStitchLayout`); renderer in `backend/src/imageWorkspace.ts` (`compositeTransformedLayer`,
  `createRenderCanvas`, `encodeRenderCanvas`).
- Limits and defaults: max 32 inputs, max source edge 16384, max output pixels 160,000,000, max
  output edge 32768, default feather 32 px, default background `#121214`, max edge configurable
  down to 64 px. `normalizeStitchConfig` clamps integer fields: feather `0..1024`, overlap
  `0..16384` (negative overlap clamps to 0), output edge `64..32768`.
- Layouts:
  - `row`: sources left→right, optional `overlapPx`; each source's placement is `(cursor, 0)` and
    cursor advances by `previous.width - overlap`. Width is the exact cursor end, height is the
    max source height. If overlap > 0 and feather > 0, sources after the first get a linear alpha
    feather ramp along **x** over `min(featherPx, overlapPx)` local source pixels.
  - `col`: top→bottom with y cursor and height/width swapped; feather axis **y**.
  - `manual`: each source uses its `stitch.items[]` transform (identity when absent), bounds are
    unioned, output origin shifts all placements by `(-floor(minX), -floor(minY))`; no feather
    ramp (`featherAxis: null`, `featherLength: 0`).
- Layout errors fail closed: `no_sources` (empty), `too_many_sources`, `invalid_source_size`,
  `invalid_overlap` (overlap ≥ min source dimension), `empty_output`, `output_too_large`
  (exceeds output edge or 160 MP pixel cap).
- Server path:
  - Source dimensions validated ≤ 16384; each source decoded at native scale. If a source's max
    edge exceeds 4096 and `fullResolution` is not true, it is read through an in-memory 4096
    scaled fallback; in manual layout the item's transform fields are scaled by the same factor
    so geometry stays consistent, and the factor is reported via prepared layout. Explicit
    `fullResolution: true` reads at native dimensions within the output limits.
  - Canvas filled with the parsed background (valid `#RRGGBB`, fallback `#121214`); each source
    composited through `compositeTransformedLayer` with premultiplied bilinear filtering.
  - Output encoded as JPEG quality 90 (via `sharp`, no explicit EXIF orientation transform) and
    archived into the project image library as `<session name>.stitched.jpg` (name sanitized,
    default `stitch`); originals untouched.
  - Jobs: `createStitchJobManager` keeps an in-memory registry with max 50 retained entries and
    finished entries pruned after 10 minutes. Per-project queue/concurrency 1; phases
    `queued → loading → rendering i/n → encoding → archiving → done` (or `error`/`cancelled`),
    progress 0→100, cancel flag checked before each source, after decode, before encode/archive
    and before starting a queued job. Temp file in `<dataRoot>/tmp` removed in `finally`.
- Reproducible stitch benchmark (two 2048×1536 inputs, row layout, overlap 0, no feather):
  output 4096×1536, wall 408–474 ms, job elapsed 390–430 ms, process RSS ~171 MB (baseline ~107 MB);
  four 960×720 inputs with overlap 24/feather 24: output 3768×720, ~261 ms, RSS ~178 MB.

### 7.5 Workspace UI

- Left rail: global/project library picker and session sources (Ref/Move roles, reorder, remove);
  saved session list with new/load/rename/delete.
- Center: canvas with pan/wheel zoom/double-click fit, overlay/side-by-side/difference comparison,
  opacity slider, reference + moving layers, control-point markers, stitch result strip with
  download/open in library.
- Right panel: numeric dx/dy, rotation, uniform scale, pivot, flip toggles, nudge buttons,
  fit-to-reference, inverse, reset; control-points table with Fit; auto-register with progress and
  metrics (low-confidence notice, not auto-applied); stitch layout/overlap/feather/max
  edge/background/fullResolution/manual placement controls; Save session, Save registered copy,
  Run stitch with progress bar and Cancel.
- Poll stitch job status about every 350 ms; `AbortController` cancels polling on unmount.
- All controls use existing Light/Dark tokens and compact engineering components.

## 8. Limits, Errors, Teardown

- Upload cap: existing multer limits + reject unsupported formats with 400; corrupt files are
  never archived.
- Library ids validated (`^[a-f0-9]{64}$`); file paths resolved under their scope root with prefix
  checks; project id validated by the existing `SAFE_ID` style.
- Jobs bounded as above; temp files removed in `finally`; per-project serialization prevents
  overlapping renders; cancel stops between units.
- Backend build: `npm run build -w backend`; frontend typecheck:
  `npx tsc --noEmit -p frontend/tsconfig.json`.

## 9. Fixtures, Accuracy and Verification

- `backend/src/imageLibrary.test.ts`: formats (PNG/JPEG/WebP/TIFF/QOI/BMP), dedup within a scope,
  isolation between scopes, thumbnails, collections/search/sort, usage, dependency delete, upload
  caps, API flow.
- `backend/src/diePreview.test.ts`: deterministic order, base+alpha+legacy composite, cache hit
  and invalidation, empty die returns null.
- `backend/src/projectIO.test.ts`: settings.json, project image-library, workspace sessions ZIP
  round-trip, unsafe entry rejection, fail-closed validation, legacy ZIP import.
- `backend/src/imageRegistration.test.ts`: synthetic 640×480 fixture with known
  `dx=+13.4, dy=-7.2, 2.5°, scale=1.015`; translation error ≤1.0 px, rotation ≤0.5°, scale ≤0.01,
  score >0.9; determinism; low-confidence path; timing recorded.
- `backend/src/imageStitch.test.ts`: sessions API round-trip/sanitize/delete; registered copy
  archives PNG and leaves originals untouched; row stitch exact dimensions/feather continuity and
  archived JPEG; limits rejection; stitch cancel path; manual layout and source scale fallback.
- Frontend tests: `imageWorkspaceMath.test.ts` (16), `api/imageWorkspace.test.ts` (5),
  `workspaceHistory.test.ts` (4), `workspacePreview.test.ts` (10) — 35 tests covering shared
  transform math, control-point fit, stitch config/layout/errors, API client URLs/bodies, history
  undo/redo/nudge, preview geometry and snapshot building.
- Bench script: `testdata/performance/gate7-workspace-bench.mjs`, outputs under gitignored
  `testdata/performance/.out/gate7/` (`summary.json` + synthetic PNG fixtures).
- Latest full regression results and commit hashes: `docs/reports/gate7-image-workspace-report.md`.

## 10. Gate 8 i18n (outline, implemented separately)

- `i18next` + `react-i18next`-style namespaced dictionaries under
  `frontend/src/i18n/<lang>/<namespace>.json`; EN fallback, full RU parity; interpolation and
  pluralization; typed keys; missing-key detection; language persisted as a user preference and
  switchable live; technical identifiers stay literal. Details: `docs/reports/gate8-i18n-report.md`.
