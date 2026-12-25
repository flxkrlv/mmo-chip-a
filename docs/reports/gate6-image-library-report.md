# Gate 6 — Image Library, Composite Preview, DIE/ZIP Compatibility

Date: 2026-12-24
Branch: `integration/analog-re-wip` (local only, not pushed)
Scope: `docs/design/IMAGE_WORKSPACE_DESIGN.md`, shared/browser/backend image library, composite DIE preview, DIE/ZIP integration, `/images` UI, ThumbCard composite thumbnail + WS presence badge.
Deferred to later gates: Image Workspace Registration/Photo Stitch (Gate 7), full i18n (Gate 8), RBAC on library mutations (Gate 9), Paint (not started).

## 1. Storage & dedup

- Global scope: `<dataRoot>/image-library/` (`original`, `thumb`, `preview`, `index.json`).
- Project scope: `<projectDir>/image-library/` (managed `data/dies/<id>/image-library/` or folder project `image-library/`).
- Asset id is the bare 64-hex SHA-256 of the stored original bytes, unique within a scope. Per-scope dedup only: the same bytes in global and project are two separate assets, and deleting one scope never touches the other.
- Untouched original bytes preserved; decoded metadata (format, width, height) is read from content, not the file extension. Formats: PNG, JPEG, WebP, TIFF, QOI, BMP. BMP is normalised to PNG at upload through the existing Gate 2 decoder; other formats are stored as uploaded.
- Derivatives generated lazily and cached: `thumb` JPEG max edge 320 and `preview` JPEG max edge 1024 (alpha-preserving source for overlay/QOI composite previews).
- Index schema (`index.json`): `{ version, collections, assets }`; built-in `all` collection always present and every asset belongs to it.
- Shared types/helpers live in `shared/src/imageLibrary.ts` and are exported via `shared/package.json`.
- Backend implementation lives in `backend/src/imageLibrary.ts`; test suite `backend/src/imageLibrary.test.ts` (8 tests).

## 2. Image Library API

Global router mounted at `/api/image-library`; project mirror at `/api/dies/:dieId/image-library` (same handler factory).

| Method | Path | Notes |
|---|---|---|
| GET | `/` | list; `q`, `format`, `collection`, `sort=name\|createdAt\|size\|width\|height`, `order=asc\|desc`, `limit`, `offset`; returns `{ images, total, limit, offset, collections }` |
| POST | `/upload` | multipart `file`, optional `name`, repeated `collections`; 201 new or 200 duplicate `{ image, duplicate }` |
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

- Auth: list, uploads and all mutations require authentication; only the three public GET routes are allowlisted in `backend/src/app.ts` (`path.startsWith("/image-library/")` plus strict suffix check so the list route stays auth-protected).
- Project list responses add `usage` per asset; usage refs are `{ kind: "base" | "overlay" | "workspace", dieId?, dieName?, sessionId?, label?, sourceId? }`.
- Delete protection rules:
  - Project scope: a base original whose hash equals the asset id, or an overlay manifest carrying `libraryAssetId === assetId` / original hash match, blocks delete with 409 and lists the references.
  - Global scope: a saved workspace session referencing the asset blocks delete with 409. A global asset used by a project overlay is not blocked (the project library holds its own archived copy). This matches the design and is covered by tests.
- Collections: create/delete/rename-style membership edits via `PATCH`; deleting a collection never deletes images.

## 3. Composite DIE preview

`backend/src/diePreview.ts` (`ensureDiePreview`) serves `GET /api/dies/:dieId/image` and card thumbnails:

- Canvas = base at native `levels[maxZoomLevel]` dimensions unioned with the native dimensions of all overlay sources; never the 40000² work area.
- Deterministic visibility order: base at the bottom, then overlay manifests sorted by `createdAt` ascending then `id` ascending; legacy flat overlay files appended last sorted by filename ascending.
- Placement at `(0, 0)` at native dimensions, uniformly scaled into the preview box (max edge 512, no enlargement), background `{ r: 18, g: 18, b: 20 }`.
- Opaque sources use the cached 4096 JPEG preview; alpha sources use a cached alpha-preserving PNG (max edge 1024); QOI is decoded through the shared QOI reader.
- Cache key is a hash over die id, canvas dims, base path/basename+mtime+size, every overlay's id/updatedAt/dims/alpha/tileFormat/original basename, legacy file names/mtimes/sizes, max edge, and `PREVIEW_POLICY_VERSION`. Cached at `<projectDir>/previews/die-<hash>.512.jpg`; a changed input yields a new key, stale `die-*.512.jpg` files are pruned best-effort after a successful render.
- Empty DIE with no base and no overlays returns 404 from `/image`.
- `backend/src/api/tiles.ts` `/image` route wired to `ensureDiePreview`.

## 4. DIE & ZIP compatibility

- `backend/src/api/overlayImages.ts`: overlay upload (`importOverlayImage`) now archives the untouched upload into the project image library (best effort — archive failure never fails the overlay upload) and writes optional `libraryAssetId` on the overlay manifest.
- New route `POST /api/dies/:dieId/overlay-images/from-library` `{ assetId, scope, name? }`: reads the original from the global or project library and imports it through the normal overlay pipeline under a new source id. No new DIE is created; the base-image + overlay model is unchanged.
- `backend/src/dieImport/importer.ts`: DIE import archives the base original into the project image library after the move (best effort).
- `backend/src/api/projectIO.ts`:
  - ZIP export adds `settings.json` when present and `image-library/index.json` + `image-library/<sha256>.<ext>` originals only (no derivatives/thumbnails). Original bytes are sanitized/copied without modification.
  - ZIP import whitelists `settings.json` and `image-library/<sha256>.<ext>` + `index.json` with strict filename validation, stages and validates/rewrites the index (`version`, arrays, ids/formats), fails closed if originals lack an index (or entries lack originals), drops orphan files, moves into the project on commit, and rolls back/prunes on failure.
  - Legacy projects without these entries import exactly as before; project format fields are unchanged.
- `backend/src/projectIO.test.ts` extended (10 tests now) covering settings + image-library ZIP round-trip, validation, orphans and legacy import.

## 5. Frontend — Image Library UI

- New API client `frontend/src/api/imageLibrary.ts`: typed wrappers for list, collections, upload, update, delete, usage, public URL builders (`thumbnail`, `preview`, `original`), format helpers, `insertOverlayFromLibrary`. Covered by `frontend/src/api/imageLibrary.test.ts` (5 tests).
- New route `/images` (`frontend/src/routes/ImagesPage.tsx`), lazy-loaded in `App.tsx`, "Images" tab in `TopBar.tsx` with hotkey `Shift+6` (`NAV_HOTKEYS["6"] = 8` in `frontend/src/lib/hotkeys.ts`). Defaults to project scope when a die exists (`?die=` overrides session `dieId`), automatically falls back to global when no project is open.
- `ImagesPage` keeps the existing compact engineering UI and Light/Dark tokens: scope switch (Global / Project · name), debounced search, format filter, collection filter, create/delete collection via existing dialogs, sort selector + asc/desc toggle, load-more pagination, multi-file upload and drag-drop overlay, card grid (thumbnail, format/used chips, dimensions/size, original filename), and a detail modal (preview, metadata, sha256, download original, rename, delete with 409 usage display, collection checkboxes, usage list).
- Overlay picker: `frontend/src/components/dieViewer/ImageLibraryPickerDialog.tsx`, wired into `OutlineTree.tsx` as an "Add from Library…" row under Overlay Layers with project/global switch + search; picking calls `insertOverlayFromLibrary` and adds the new tiled overlay source. `frontend/src/api/overlayImages.ts` gained `libraryAssetId?`.
- `ThumbCard` (`frontend/src/components/library/ThumbCard.tsx`) now always renders `/api/dies/:id/image?v=<updatedAt>` (composite preview for every DIE, not just QOI) and shows a small green-dot viewer count badge derived from the existing WS presence `useOnlineUsers` filtered by `user.dieId === die.id`. Full RBAC on presence is deferred (Gate 9).

## 6. Verification

- `npx tsc --noEmit -p frontend/tsconfig.json`: clean.
- `npm test -w frontend`: 91 files / 720 tests pass.
- `npm test -w backend` with empty `JWT_SECRET`: 337 tests total, 330 pass, 7 pre-existing skips, 0 fail (includes `imageLibrary.test.ts` 8/8 and extended `projectIO.test.ts`).
- `npm run build -w backend`: clean.
- `npm run build -w frontend`: clean; `ImagesPage` chunk ~14.5 kB. Pre-existing chunk-size warnings remain unchanged.

## 7. Changed files (Gate 6)

- Docs: `docs/design/IMAGE_WORKSPACE_DESIGN.md`, `docs/reports/gate6-image-library-report.md`, `docs/archive/CONTRIBUTOR_INTEGRATION_PLAN.md`.
- Shared: `shared/src/imageLibrary.ts` (new), `shared/package.json`.
- Backend: `backend/src/imageLibrary.ts` (new), `backend/src/diePreview.ts` (new), `backend/src/imageLibrary.test.ts` (new), `backend/src/api/overlayImages.ts`, `backend/src/api/projectIO.ts`, `backend/src/api/tiles.ts`, `backend/src/app.ts`, `backend/src/dieImport/importer.ts`, `backend/src/projectIO.test.ts`, `backend/package.json`.
- Frontend: `frontend/src/api/imageLibrary.ts` (new), `frontend/src/routes/ImagesPage.tsx` (new), `frontend/src/components/dieViewer/ImageLibraryPickerDialog.tsx` (new), `frontend/src/api/imageLibrary.test.ts` (new), `frontend/src/api/overlayImages.ts`, `frontend/src/components/dieViewer/OutlineTree.tsx`, `frontend/src/components/library/ThumbCard.tsx`, `frontend/src/App.tsx`, `frontend/src/components/shell/TopBar.tsx`, `frontend/src/lib/hotkeys.ts`.

## 8. Limitations / deferred

- Registration and Photo Stitch workspace, saved workspace sessions and auto-registration: Gate 7.
- i18n EN/RU: Gate 8.
- RBAC/admin for library mutations and presence: Gate 9 (not started). Any authenticated user may upload/modify/delete library assets in this gate.
- No new WS event for image-library changes; UI refreshes locally after mutations.
- Paint dialog and contributor `StitchPage` code were not copied; Gate 7 reimplements Stitch non-destructively against the current DIE model (F044).
