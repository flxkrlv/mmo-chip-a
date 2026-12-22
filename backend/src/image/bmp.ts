import { promises as fs } from "node:fs";
import sharp from "sharp";

/**
 * BMP decoder for the uncompressed layouts users actually have from cameras
 * and older tools: 8-bit indexed, 24-bit BGR, 32-bit BGRA, 32-bit
 * BI_BITFIELDS, bottom-up or top-down. The bundled libvips has no BMP loader,
 * so imports convert BMP to PNG and then reuse the existing image pipeline.
 *
 * Every header field is validated and dimensions are checked against explicit
 * input-byte and pixel budgets before any pixel buffer or sharp image is
 * allocated. RLE and 16-bit BMPs are rejected with a specific error.
 */
export class BmpDecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BmpDecodeError";
  }
}

export const DEFAULT_BMP_MAX_INPUT_BYTES = 512 * 1024 * 1024;
export const DEFAULT_BMP_MAX_PIXELS = 100_000_000;

export interface BmpToPngOptions {
  /** Largest accepted BMP byte length. Default: 512 MiB. */
  maxInputBytes?: number;
  /** Largest accepted width * height. Default: 100 million pixels. */
  maxPixels?: number;
}

interface ChannelMask {
  mask: number;
  shift: number;
  width: number;
  max: number;
}

function normalizeLimit(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : fallback;
}

/** True when the buffer starts with the BMP signature. */
export function isBmp(buffer: Buffer): boolean {
  return buffer.length >= 2 && buffer[0] === 0x42 && buffer[1] === 0x4d;
}

/** True when the file starts with the BMP signature; missing files are false. */
export async function isBmpFile(filePath: string): Promise<boolean> {
  let handle: Awaited<ReturnType<typeof fs.open>> | null = null;
  try {
    handle = await fs.open(filePath, "r");
    const header = Buffer.alloc(2);
    const { bytesRead } = await handle.read(header, 0, 2, 0);
    return bytesRead >= 2 && isBmp(header);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  } finally {
    await handle?.close().catch(() => {});
  }
}

function parseMask(mask: number, channel: string): ChannelMask {
  const unsigned = mask >>> 0;
  if (unsigned === 0) {
    throw new BmpDecodeError(`BMP BI_BITFIELDS has an empty ${channel} mask`);
  }
  let shifted = unsigned;
  let shift = 0;
  while ((shifted & 1) === 0) {
    shifted >>>= 1;
    shift += 1;
  }
  const width = 32 - Math.clz32(shifted);
  const max = width === 32 ? 0xffffffff : 2 ** width - 1;
  if (shifted !== max) {
    throw new BmpDecodeError(`BMP BI_BITFIELDS has a non-contiguous ${channel} mask`);
  }
  return { mask: unsigned, shift, width, max };
}

function extractMasked(value: number, channel: ChannelMask): number {
  const bits = ((value & channel.mask) >>> channel.shift) >>> 0;
  if (channel.width === 8) return bits & 0xff;
  return Math.round((bits * 255) / channel.max);
}

/** Convert one BMP buffer to a lossless 24-bit PNG for the existing pipeline. */
export async function bmpToPng(
  buffer: Buffer,
  options: BmpToPngOptions = {}
): Promise<Buffer> {
  const maxInputBytes = normalizeLimit(options.maxInputBytes, DEFAULT_BMP_MAX_INPUT_BYTES);
  const maxPixels = normalizeLimit(options.maxPixels, DEFAULT_BMP_MAX_PIXELS);
  if (buffer.length > maxInputBytes) {
    throw new BmpDecodeError(
      `BMP input exceeds the ${maxInputBytes} byte limit (${buffer.length} bytes)`
    );
  }
  if (!isBmp(buffer)) {
    throw new BmpDecodeError("not a BMP file");
  }
  if (buffer.length < 54) {
    throw new BmpDecodeError("truncated BMP header");
  }

  const dataOffset = buffer.readUInt32LE(10);
  const headerSize = buffer.readUInt32LE(14);
  if (headerSize < 40) {
    throw new BmpDecodeError(`unsupported BMP header size: ${headerSize}`);
  }
  if (14 + headerSize > buffer.length) {
    throw new BmpDecodeError("truncated BMP header");
  }

  const width = buffer.readInt32LE(18);
  const rawHeight = buffer.readInt32LE(22);
  const planes = buffer.readUInt16LE(26);
  const bpp = buffer.readUInt16LE(28);
  const compression = buffer.readUInt32LE(30);

  if (planes !== 1) {
    throw new BmpDecodeError(`unsupported BMP plane count: ${planes}`);
  }
  if (width <= 0 || rawHeight === 0) {
    throw new BmpDecodeError("invalid BMP dimensions");
  }
  const height = rawHeight < 0 ? -rawHeight : rawHeight;
  const topDown = rawHeight < 0;

  if (compression === 1 || compression === 2) {
    throw new BmpDecodeError("RLE-compressed BMP is not supported");
  }
  if (compression !== 0 && compression !== 3) {
    throw new BmpDecodeError(`unsupported BMP compression: ${compression}`);
  }
  if (bpp === 16) {
    throw new BmpDecodeError("16-bit BMP is not supported");
  }
  if (bpp !== 8 && bpp !== 24 && bpp !== 32) {
    throw new BmpDecodeError(`unsupported BMP depth: ${bpp}`);
  }
  if (compression === 3 && bpp !== 32) {
    throw new BmpDecodeError("BI_BITFIELDS BMP is only supported at 32 bits per pixel");
  }

  const pixelCount = width * height;
  if (!Number.isSafeInteger(pixelCount) || pixelCount <= 0) {
    throw new BmpDecodeError("BMP dimensions overflow the supported pixel count");
  }
  if (pixelCount > maxPixels) {
    throw new BmpDecodeError(
      `BMP image exceeds the ${maxPixels} pixel limit (${pixelCount} pixels)`
    );
  }
  const outputBytes = pixelCount * 3;
  if (!Number.isSafeInteger(outputBytes)) {
    throw new BmpDecodeError("BMP pixel buffer size overflows");
  }

  if (dataOffset < 14 + headerSize || dataOffset > buffer.length) {
    throw new BmpDecodeError("truncated BMP pixel data");
  }

  let masks: { r: ChannelMask; g: ChannelMask; b: ChannelMask } | null = null;
  if (compression === 3) {
    // Masks live at bytes 54..65, either inside a >=52-byte DIB header or
    // directly after a 40-byte BITMAPINFOHEADER.
    if (buffer.length < 66) {
      throw new BmpDecodeError("truncated BMP color masks");
    }
    if (headerSize < 52 && dataOffset < 66) {
      throw new BmpDecodeError("BMP color masks overlap pixel data");
    }
    const r = parseMask(buffer.readUInt32LE(54), "red");
    const g = parseMask(buffer.readUInt32LE(58), "green");
    const b = parseMask(buffer.readUInt32LE(62), "blue");
    if (((r.mask & g.mask) | (r.mask & b.mask) | (g.mask & b.mask)) !== 0) {
      throw new BmpDecodeError("BMP BI_BITFIELDS color masks overlap");
    }
    masks = { r, g, b };
  }

  const paletteOffset = 14 + headerSize;
  let paletteEntries = 0;
  if (bpp === 8) {
    const clrUsed = buffer.readUInt32LE(46);
    if (clrUsed > 256) {
      throw new BmpDecodeError(`invalid BMP palette size: ${clrUsed}`);
    }
    paletteEntries = clrUsed === 0 ? 256 : clrUsed;
    const paletteEnd = paletteOffset + paletteEntries * 4;
    if (paletteEnd > buffer.length || paletteEnd > dataOffset) {
      throw new BmpDecodeError("truncated BMP palette");
    }
  }

  const rowSize = Math.ceil((width * bpp) / 32) * 4;
  const dataSize = rowSize * height;
  if (!Number.isSafeInteger(dataSize) || dataSize > buffer.length - dataOffset) {
    throw new BmpDecodeError("truncated BMP pixel data");
  }

  const bytesPerPixel = bpp / 8;
  const out = Buffer.allocUnsafe(outputBytes);
  for (let y = 0; y < height; y += 1) {
    const srcRow = topDown ? y : height - 1 - y;
    const rowStart = dataOffset + srcRow * rowSize;
    for (let x = 0; x < width; x += 1) {
      const src = rowStart + x * bytesPerPixel;
      let r: number;
      let g: number;
      let b: number;
      if (bytesPerPixel === 1) {
        const index = buffer[src]!;
        if (index >= paletteEntries) {
          throw new BmpDecodeError(`BMP palette index out of range: ${index}`);
        }
        const entry = paletteOffset + index * 4;
        b = buffer[entry]!;
        g = buffer[entry + 1]!;
        r = buffer[entry + 2]!;
      } else if (masks) {
        const value = buffer.readUInt32LE(src);
        r = extractMasked(value, masks.r);
        g = extractMasked(value, masks.g);
        b = extractMasked(value, masks.b);
      } else {
        b = buffer[src]!;
        g = buffer[src + 1]!;
        r = buffer[src + 2]!;
      }
      const dst = (y * width + x) * 3;
      out[dst] = r;
      out[dst + 1] = g;
      out[dst + 2] = b;
    }
  }

  return sharp(out, {
    raw: { width, height, channels: 3 },
    limitInputPixels: false
  })
    .png()
    .toBuffer();
}

/**
 * File entry point: enforces the input-byte limit against the on-disk size
 * before loading the file into memory, then decodes it to PNG.
 */
export async function bmpToPngFromFile(
  filePath: string,
  options: BmpToPngOptions = {}
): Promise<Buffer> {
  const maxInputBytes = normalizeLimit(options.maxInputBytes, DEFAULT_BMP_MAX_INPUT_BYTES);
  const stat = await fs.stat(filePath);
  if (stat.size > maxInputBytes) {
    throw new BmpDecodeError(
      `BMP input exceeds the ${maxInputBytes} byte limit (${stat.size} bytes)`
    );
  }
  const buffer = await fs.readFile(filePath);
  return bmpToPng(buffer, { ...options, maxInputBytes });
}
