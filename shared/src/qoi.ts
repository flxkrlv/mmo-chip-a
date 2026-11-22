/**
 * QOI ("Quite OK Image") codec — https://qoiformat.org/
 *
 * A tiny, lossless image format with an extremely cheap decoder (no Huffman,
 * no DCT, no filtering), which makes it a good fit for the tiled viewer: a
 * 512×512 tile decodes in a few milliseconds and can be done in a worker.
 *
 * The decoder always returns RGBA pixels so callers can hand the result to
 * `ImageData` / `createImageBitmap` without caring about the source channel
 * count. The encoder accepts RGB or RGBA input and emits a spec-compliant
 * stream for the same number of channels.
 *
 * This module is dependency-free and importable from both Node (backend) and
 * the browser (frontend worker).
 */

const MAGIC_0 = 0x71; // q
const MAGIC_1 = 0x6f; // o
const MAGIC_2 = 0x69; // i
const MAGIC_3 = 0x66; // f
const HEADER_SIZE = 14;

const OP_INDEX = 0x00;
const OP_DIFF = 0x40;
const OP_LUMA = 0x80;
const OP_RUN = 0xc0;
const OP_RGB = 0xfe;
const OP_RGBA = 0xff;

const MASK_2 = 0xc0;
const MASK_6 = 0x3f;

export interface QoiHeader {
  width: number;
  height: number;
  channels: 3 | 4;
  colorspace: 0 | 1;
}

export interface DecodedQoi extends QoiHeader {
  /** RGBA pixels, `width * height * 4` bytes. */
  data: Uint8Array;
}

export function isQoi(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === MAGIC_0 &&
    bytes[1] === MAGIC_1 &&
    bytes[2] === MAGIC_2 &&
    bytes[3] === MAGIC_3
  );
}

/** Parse the 14-byte header; null when the buffer is not a valid QOI image. */
export function readQoiHeader(bytes: Uint8Array): QoiHeader | null {
  if (bytes.length < HEADER_SIZE || !isQoi(bytes)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(4, false);
  const height = view.getUint32(8, false);
  const channels = bytes[12];
  const colorspace = bytes[13];
  if (width === 0 || height === 0) return null;
  if (channels !== 3 && channels !== 4) return null;
  return {
    width,
    height,
    channels,
    colorspace: colorspace === 1 ? 1 : 0
  };
}

/**
 * Decode a QOI stream to RGBA. Throws on malformed/truncated data instead of
 * returning a partially-filled image.
 */
export function decodeQoi(input: Uint8Array): DecodedQoi {
  const header = readQoiHeader(input);
  if (!header) throw new Error("Not a QOI image");
  const { width, height, channels, colorspace } = header;
  const pixelCount = width * height;
  if (!Number.isSafeInteger(pixelCount) || pixelCount <= 0) {
    throw new Error("Invalid QOI dimensions");
  }

  const data = new Uint8Array(pixelCount * 4);
  const index = new Uint32Array(64);
  // QOI's "previous pixel" starts at (0, 0, 0, 255), packed r<<24|g<<16|b<<8|a.
  let px = 0x000000ff;
  let pos = HEADER_SIZE;
  const end = input.length;

  for (let i = 0; i < pixelCount; i += 1) {
    if (pos >= end) throw new Error("Truncated QOI stream");
    const b1 = input[pos++]!;

    if (b1 === OP_RGB) {
      if (pos + 3 > end) throw new Error("Truncated QOI RGB op");
      const r = input[pos++]!;
      const g = input[pos++]!;
      const b = input[pos++]!;
      px = ((r << 24) | (g << 16) | (b << 8) | (px & 0xff)) >>> 0;
    } else if (b1 === OP_RGBA) {
      if (pos + 4 > end) throw new Error("Truncated QOI RGBA op");
      const r = input[pos++]!;
      const g = input[pos++]!;
      const b = input[pos++]!;
      const a = input[pos++]!;
      px = ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
    } else {
      const tag = b1 & MASK_2;
      if (tag === OP_INDEX) {
        px = index[b1 & MASK_6]!;
      } else if (tag === OP_DIFF) {
        const r = (((px >>> 24) & 0xff) + ((b1 >> 4) & 0x03) - 2) & 0xff;
        const g = (((px >>> 16) & 0xff) + ((b1 >> 2) & 0x03) - 2) & 0xff;
        const b = (((px >>> 8) & 0xff) + (b1 & 0x03) - 2) & 0xff;
        px = ((r << 24) | (g << 16) | (b << 8) | (px & 0xff)) >>> 0;
      } else if (tag === OP_LUMA) {
        if (pos >= end) throw new Error("Truncated QOI LUMA op");
        const b2 = input[pos++]!;
        const dg = (b1 & MASK_6) - 32;
        const dr = dg + ((b2 >> 4) & 0x0f) - 8;
        const db = dg + (b2 & 0x0f) - 8;
        const r = (((px >>> 24) & 0xff) + dr) & 0xff;
        const g = (((px >>> 16) & 0xff) + dg) & 0xff;
        const b = (((px >>> 8) & 0xff) + db) & 0xff;
        px = ((r << 24) | (g << 16) | (b << 8) | (px & 0xff)) >>> 0;
      } else {
        // OP_RUN: repeat the previous pixel.
        const run = (b1 & MASK_6) + 1;
        if (i + run > pixelCount) throw new Error("QOI run exceeds image");
        const r = (px >>> 24) & 0xff;
        const g = (px >>> 16) & 0xff;
        const b = (px >>> 8) & 0xff;
        const a = px & 0xff;
        const offset = i * 4;
        for (let k = 0; k < run; k += 1) {
          const o = offset + k * 4;
          data[o] = r;
          data[o + 1] = g;
          data[o + 2] = b;
          data[o + 3] = a;
        }
        // Every repeated pixel has the same hash slot; one update is enough.
        index[hashPixel(px)] = px;
        i += run - 1;
        continue;
      }
    }

    const o = i * 4;
    data[o] = (px >>> 24) & 0xff;
    data[o + 1] = (px >>> 16) & 0xff;
    data[o + 2] = (px >>> 8) & 0xff;
    data[o + 3] = px & 0xff;
    index[hashPixel(px)] = px;
  }

  return { width, height, channels, colorspace, data };
}

/**
 * Encode RGB (`channels = 3`) or RGBA (`channels = 4`) pixels. The input must
 * contain `width * height * channels` bytes; extra bytes are ignored.
 */
export function encodeQoi(
  pixels: Uint8Array,
  width: number,
  height: number,
  channels: 3 | 4 = 4
): Uint8Array {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
    throw new Error("Invalid QOI dimensions");
  }
  if (width > 0xffffffff || height > 0xffffffff) throw new Error("QOI dimensions too large");
  const pixelCount = width * height;
  const sourceLength = pixelCount * channels;
  if (pixels.length < sourceLength) {
    throw new Error("Pixel buffer is too small");
  }

  // Worst case: every pixel is an RGB/RGBA op (4/5 bytes) plus header and end.
  const out = new Uint8Array(HEADER_SIZE + pixelCount * (channels + 1) + 8);
  out[0] = MAGIC_0;
  out[1] = MAGIC_1;
  out[2] = MAGIC_2;
  out[3] = MAGIC_3;
  const view = new DataView(out.buffer);
  view.setUint32(4, width, false);
  view.setUint32(8, height, false);
  out[12] = channels;
  // sRGB with linear alpha: the only combination viewers reliably assume.
  out[13] = 0;

  const index = new Uint32Array(64);
  let prev = 0x000000ff;
  let prevR = 0;
  let prevG = 0;
  let prevB = 0;
  let prevA = 255;
  let run = 0;
  let pos = HEADER_SIZE;

  for (let i = 0, src = 0; i < pixelCount; i += 1, src += channels) {
    const r = pixels[src]!;
    const g = pixels[src + 1]!;
    const b = pixels[src + 2]!;
    const a = channels === 4 ? pixels[src + 3]! : 255;
    const px = ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;

    if (px === prev) {
      run += 1;
      if (run === 62) {
        out[pos++] = OP_RUN | (run - 1);
        run = 0;
      }
      continue;
    }

    if (run > 0) {
      out[pos++] = OP_RUN | (run - 1);
      run = 0;
    }

    const hash = hashPixel(px);
    if (index[hash] === px) {
      out[pos++] = OP_INDEX | hash;
    } else {
      index[hash] = px;
      if (a === prevA) {
        const dr = (r - prevR) << 24 >> 24;
        const dg = (g - prevG) << 24 >> 24;
        const db = (b - prevB) << 24 >> 24;
        if (dr >= -2 && dr <= 1 && dg >= -2 && dg <= 1 && db >= -2 && db <= 1) {
          out[pos++] = OP_DIFF | ((dr + 2) << 4) | ((dg + 2) << 2) | (db + 2);
        } else {
          const drDg = dr - dg;
          const dbDg = db - dg;
          if (
            dg >= -32 && dg <= 31 &&
            drDg >= -8 && drDg <= 7 &&
            dbDg >= -8 && dbDg <= 7
          ) {
            out[pos++] = OP_LUMA | (dg + 32);
            out[pos++] = ((drDg + 8) << 4) | (dbDg + 8);
          } else {
            out[pos++] = OP_RGB;
            out[pos++] = r;
            out[pos++] = g;
            out[pos++] = b;
          }
        }
      } else {
        out[pos++] = OP_RGBA;
        out[pos++] = r;
        out[pos++] = g;
        out[pos++] = b;
        out[pos++] = a;
      }
    }

    prev = px;
    prevR = r;
    prevG = g;
    prevB = b;
    prevA = a;
  }

  if (run > 0) out[pos++] = OP_RUN | (run - 1);

  // Eight-byte padding / stream end marker (seven zeros followed by 1).
  pos += 7;
  out[pos++] = 1;
  return out.subarray(0, pos);
}

function hashPixel(px: number): number {
  return (
    (((px >>> 24) & 0xff) * 3 +
      ((px >>> 16) & 0xff) * 5 +
      ((px >>> 8) & 0xff) * 7 +
      (px & 0xff) * 11) %
    64
  );
}
