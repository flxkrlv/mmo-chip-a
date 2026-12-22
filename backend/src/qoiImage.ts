/**
 * Backend glue for QOI: read headers without decoding, encode sharp pipelines
 * to QOI tiles, and turn QOI originals into the lossless pyramidal TIFF the
 * existing lazy-tile/crop pipeline expects.
 *
 * sharp/libvips has no QOI support, so the codec lives in `shared/qoi` and
 * this module only handles file/stream plumbing.
 */
import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { decodeQoi, encodeQoi, readQoiHeader, type DecodedQoi, type QoiHeader } from "shared/qoi";

/** Read only the 14-byte header; null when the file is not QOI. */
export async function readQoiHeaderFromFile(filePath: string): Promise<QoiHeader | null> {
  let handle: Awaited<ReturnType<typeof fs.open>> | null = null;
  try {
    handle = await fs.open(filePath, "r");
    const buffer = Buffer.alloc(14);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead < 14) return null;
    return readQoiHeader(buffer);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  } finally {
    await handle?.close().catch(() => {});
  }
}

export async function readQoiFile(filePath: string): Promise<DecodedQoi> {
  return decodeQoi(await fs.readFile(filePath));
}

/**
 * Encode a sharp pipeline (after any resize) as QOI. Alpha is dropped for
 * opaque sources so base tiles stay 25% smaller.
 */
export async function encodeQoiFromSharp(
  image: sharp.Sharp,
  options: { alpha?: boolean } = {}
): Promise<Buffer> {
  const prepared = options.alpha ? image.ensureAlpha() : image.removeAlpha();
  const { data, info } = await prepared
    .toColourspace("srgb")
    .raw()
    .toBuffer({ resolveWithObject: true });
  const channels = info.channels === 4 ? 4 : 3;
  return Buffer.from(encodeQoi(data, info.width, info.height, channels));
}

/** Write a QOI tile atomically (a concurrent reader never sees a partial file). */
export async function writeQoiFromSharp(
  image: sharp.Sharp,
  target: string,
  options: { alpha?: boolean } = {}
): Promise<void> {
  const buffer = await encodeQoiFromSharp(image, options);
  await fs.mkdir(path.dirname(target), { recursive: true });
  const temp = `${target}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  try {
    await fs.writeFile(temp, buffer);
    await fs.rename(temp, target);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

/** Convert any sharp-readable source to a lossless tiled pyramidal TIFF. */
export async function sharpToPyramidalTiff(
  source: string | Buffer,
  destPath: string
): Promise<void> {
  await writeTiffAtomic(
    sharp(source, { limitInputPixels: false, sequentialRead: true }),
    destPath
  );
}

/** Decode a QOI file and store it as a lossless tiled pyramidal TIFF. */
export async function qoiToPyramidalTiff(sourcePath: string, destPath: string): Promise<void> {
  const decoded = await readQoiFile(sourcePath);
  await decodedQoiToPyramidalTiff(decoded, destPath);
}

/**
 * Store already-decoded RGBA pixels as a tiled pyramidal TIFF. Reuses the
 * decode done by the caller (e.g. an upload that also needs dimensions).
 */
export async function decodedQoiToPyramidalTiff(
  decoded: DecodedQoi,
  destPath: string
): Promise<void> {
  // Share the decoded memory instead of copying another ~4 bytes per pixel.
  const pixels = Buffer.from(
    decoded.data.buffer,
    decoded.data.byteOffset,
    decoded.data.byteLength
  );
  const image = sharp(pixels, {
    raw: { width: decoded.width, height: decoded.height, channels: 4 },
    limitInputPixels: false
  });
  await writeTiffAtomic(image, destPath);
}

async function writeTiffAtomic(image: sharp.Sharp, destPath: string): Promise<void> {
  await fs.mkdir(path.dirname(destPath), { recursive: true });
  const temp = `${destPath}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  try {
    await image
      .tiff({
        compression: "lzw",
        pyramid: true,
        tile: true,
        tileWidth: 512,
        tileHeight: 512
      })
      .toFile(temp);
    await fs.rename(temp, destPath);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}
