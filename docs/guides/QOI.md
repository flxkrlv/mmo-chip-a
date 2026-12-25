# QOI image support

[QOI](https://qoiformat.org/) ("Quite OK Image") is a tiny lossless image
format. It decodes with a single sequential pass — no Huffman tables, no
filtering — so a 512×512 tile decodes in a few milliseconds, much faster than
PNG. MMO Chip uses it to make tiled viewing faster.

## Where QOI is used

- **Base die image.** Import a `.qoi` file (or pass `tileFormat: "qoi"` to
  `importDieShot`) and the project's tile pyramid is written as `*.qoi` tiles
  instead of JPEG. The *original* is still converted to a lossless pyramidal
  TIFF (`<project>/original/<name>.tif`) because the ML/CV readers use sharp,
  which cannot read QOI; tile generation is a cheap cut from that TIFF.
- **Overlay images.** Uploading a `.qoi` file (POST
  `/api/dies/:dieId/overlay-images/upload`) creates a tiled overlay source
  with QOI tiles. `?tileFormat=qoi` also forces QOI tiles for PNG/JPEG/WebP
  uploads (the original is converted to a pyramidal TIFF so lazy tile
  generation stays fast).
- The manifest/record field `tileFormat: "jpg" | "png" | "qoi"` selects the
  tile encoding everywhere: tile paths, disk scans, crop assembly and the
  frontend all follow it.

## Implementation

- `shared/src/qoi.ts` — dependency-free QOI encoder/decoder (`encodeQoi`,
  `decodeQoi`, `readQoiHeader`). Used by both the backend (Node) and the
  frontend (browser worker). sharp/libvips has no QOI support, so the codec
  is implemented directly against the spec.
- Backend (`backend/src/qoiImage.ts`):
  - reads QOI headers without decoding (`readQoiHeaderFromFile`),
  - encodes sharp pipelines to QOI tiles (`encodeQoiFromSharp`), and
  - converts QOI originals to pyramidal TIFF (`qoiToPyramidalTiff`).
- Frontend: `frontend/src/renderer/qoi/` — tiles are fetched as bytes and
  decoded in a small worker pool (`qoi.worker.ts`), returning an
  `ImageBitmap` straight to `drawImage`. `DieImageLayer`,
  `OverlayImageLayer` and `dieRegion.ts` (cell crops / thumbnails) decode
  QOI tiles this way; the library thumbnail card uses the cached JPEG preview
  for QOI projects instead.
- Tile routes serve `.qoi` with `Content-Type: image/qoi`.

## Why not just PNG or JPEG?

|              | JPEG tiles      | PNG tiles          | QOI tiles                |
|--------------|-----------------|--------------------|--------------------------|
| Lossy        | yes             | no                 | no                       |
| Decode cost  | high (IDCT)     | high (zlib)        | very low (byte ops)      |
| Tile size    | small           | large              | large (≈ raw × 0.3–0.9)  |
| Alpha        | no              | yes                | yes                      |

QOI trades disk/bandwidth for decode speed. On a local backend (disk or
localhost loopback) tile bytes are cheap, so faster decode wins.

## Converting images

```bash
# Import a QOI file directly (tiles become QOI automatically):
npm run import-die -w backend -- my-die.qoi

# Build the demo project from the bundled lm2937/sirtl test images
# (converts them to testdata/qoi/*.qoi, imports base + overlay with QOI tiles):
npm run qoi:demo -w backend -- [--data-root <dir>] [--prebuild]
```

## Notes and limits

- Only tiled sources support QOI; "legacy" flat overlay files stay
  PNG/JPEG/WebP.
- The wire-likelihood map and other derived overlays stay PNG (their URLs are
  not the die's tile endpoint); the die layer knows per-source formats.
- Project export/import (ZIP) carries the TIFF original plus the manifest's
  `tileFormat`, so a QOI project survives a round trip.
