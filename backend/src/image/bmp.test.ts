import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { afterEach } from "node:test";
import sharp from "sharp";
import {
  BmpDecodeError,
  bmpToPng,
  bmpToPngFromFile,
  isBmp,
  isBmpFile
} from "./bmp.js";

const tempRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempRoots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true }))
  );
});

interface BuildBmpOptions {
  width: number;
  height: number;
  bpp: 8 | 24 | 32;
  rows: Buffer[];
  topDown?: boolean;
  compression?: number;
  masks?: [number, number, number];
  headerSize?: number;
  palette?: Array<[number, number, number]>;
  clrUsed?: number;
}

function buildBmp(options: BuildBmpOptions): Buffer {
  const {
    width,
    height,
    bpp,
    rows,
    topDown = false,
    compression = 0,
    masks,
    headerSize = 40,
    palette = [],
    clrUsed
  } = options;
  const rowSize = Math.ceil((width * bpp) / 32) * 4;
  const headerEnd = 14 + headerSize + (compression === 3 && headerSize === 40 ? 12 : 0);
  const paletteBytes = bpp === 8 ? palette.length * 4 : 0;
  const dataOffset = headerEnd + paletteBytes;
  const file = Buffer.alloc(dataOffset + rowSize * height);
  file.write("BM", 0, "ascii");
  file.writeUInt32LE(file.length, 2);
  file.writeUInt32LE(dataOffset, 10);
  file.writeUInt32LE(headerSize, 14);
  file.writeInt32LE(width, 18);
  file.writeInt32LE(topDown ? -height : height, 22);
  file.writeUInt16LE(1, 26);
  file.writeUInt16LE(bpp, 28);
  file.writeUInt32LE(compression, 30);
  file.writeUInt32LE(clrUsed ?? (bpp === 8 ? palette.length : 0), 46);
  if (compression === 3 && masks) {
    file.writeUInt32LE(masks[0] >>> 0, 54);
    file.writeUInt32LE(masks[1] >>> 0, 58);
    file.writeUInt32LE(masks[2] >>> 0, 62);
  }
  palette.forEach(([r, g, b], index) => {
    const offset = headerEnd + index * 4;
    file[offset] = b;
    file[offset + 1] = g;
    file[offset + 2] = r;
    file[offset + 3] = 0;
  });
  for (let row = 0; row < height; row += 1) {
    const source = rows[row]!;
    assert.ok(source.length <= rowSize, "test row fits the padded BMP row");
    const destinationRow = topDown ? row : height - 1 - row;
    source.copy(file, dataOffset + destinationRow * rowSize);
  }
  return file;
}

function bgrRow(pixels: Array<[number, number, number]>, bpp: 24 | 32): Buffer {
  const row = Buffer.alloc(pixels.length * (bpp / 8));
  pixels.forEach(([r, g, b], index) => {
    const offset = index * (bpp / 8);
    row[offset] = b;
    row[offset + 1] = g;
    row[offset + 2] = r;
    if (bpp === 32) row[offset + 3] = 0x7f;
  });
  return row;
}

function rgbaRow(values: Array<[number, number, number]>): Buffer {
  const row = Buffer.alloc(values.length * 4);
  values.forEach(([r, g, b], index) => {
    row.writeUInt32LE((r | (g << 8) | (b << 16)) >>> 0, index * 4);
  });
  return row;
}

async function decodePng(png: Buffer) {
  const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
  return { data, info };
}

test("isBmp detects only the BM signature", () => {
  assert.equal(isBmp(Buffer.from("BM")), true);
  assert.equal(isBmp(Buffer.from("BM\0")), true);
  assert.equal(isBmp(Buffer.from("PNG")), false);
  assert.equal(isBmp(Buffer.from([0x42])), false);
});

test("decodes 24-bit bottom-up BMP with BGR channels and padded rows", async () => {
  const top = bgrRow(
    [
      [255, 0, 0],
      [0, 255, 0],
      [0, 0, 255]
    ],
    24
  );
  const bottom = bgrRow(
    [
      [0, 0, 255],
      [0, 255, 0],
      [255, 0, 0]
    ],
    24
  );
  const bmp = buildBmp({ width: 3, height: 2, bpp: 24, rows: [top, bottom] });
  const { data, info } = await decodePng(await bmpToPng(bmp));
  assert.equal(info.width, 3);
  assert.equal(info.height, 2);
  assert.equal(info.channels, 3);
  assert.deepEqual([...data.subarray(0, 9)], [255, 0, 0, 0, 255, 0, 0, 0, 255]);
  assert.deepEqual([...data.subarray(9, 18)], [0, 0, 255, 0, 255, 0, 255, 0, 0]);
});

test("decodes 32-bit BI_RGB top-down BMP ignoring the alpha byte", async () => {
  const top = bgrRow(
    [
      [10, 20, 30],
      [40, 50, 60]
    ],
    32
  );
  const bottom = bgrRow(
    [
      [70, 80, 90],
      [100, 110, 120]
    ],
    32
  );
  const bmp = buildBmp({
    width: 2,
    height: 2,
    bpp: 32,
    topDown: true,
    rows: [top, bottom]
  });
  const { data, info } = await decodePng(await bmpToPng(bmp));
  assert.deepEqual([info.width, info.height, info.channels], [2, 2, 3]);
  assert.deepEqual([...data], [10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120]);
});

test("decodes 8-bit indexed BMP with a palette and row padding", async () => {
  const bmp = buildBmp({
    width: 3,
    height: 2,
    bpp: 8,
    palette: [
      [10, 20, 30],
      [40, 50, 60],
      [70, 80, 90]
    ],
    rows: [Buffer.from([0, 1, 2, 0xaa]), Buffer.from([2, 1, 0, 0xbb])]
  });
  const { data, info } = await decodePng(await bmpToPng(bmp));
  assert.deepEqual([info.width, info.height, info.channels], [3, 2, 3]);
  assert.deepEqual(
    [...data],
    [10, 20, 30, 40, 50, 60, 70, 80, 90, 70, 80, 90, 40, 50, 60, 10, 20, 30]
  );
});

test("decodes 32-bit BI_BITFIELDS using arbitrary RGB mask order", async () => {
  const row = Buffer.alloc(8);
  row.writeUInt32LE(0x00112233, 0);
  row.writeUInt32LE(0x00aabbcc, 4);
  const bmp = buildBmp({
    width: 2,
    height: 1,
    bpp: 32,
    compression: 3,
    masks: [0x000000ff, 0x0000ff00, 0x00ff0000],
    rows: [row]
  });
  const { data, info } = await decodePng(await bmpToPng(bmp));
  assert.deepEqual([info.width, info.height], [2, 1]);
  assert.deepEqual([...data], [0x33, 0x22, 0x11, 0xcc, 0xbb, 0xaa]);
});

test("reads BI_BITFIELDS masks stored inside a V2 header", async () => {
  const row = Buffer.alloc(4);
  row.writeUInt32LE(0x00ff8040, 0);
  const bmp = buildBmp({
    width: 1,
    height: 1,
    bpp: 32,
    headerSize: 52,
    compression: 3,
    masks: [0x000000ff, 0x0000ff00, 0x00ff0000],
    rows: [row]
  });
  const { data } = await decodePng(await bmpToPng(bmp));
  assert.deepEqual([...data], [0x40, 0x80, 0xff]);
});

test("decodes non-byte BI_BITFIELDS masks by scaling to 8 bits", async () => {
  const row = Buffer.alloc(4);
  // R=5 bits at bit 0 (0x1f), G=6 bits at bit 5 (0x7e0), B=5 bits at bit 11 (0xf800).
  row.writeUInt32LE((3 | (32 << 5) | (20 << 11)) >>> 0, 0);
  const bmp = buildBmp({
    width: 1,
    height: 1,
    bpp: 32,
    compression: 3,
    masks: [0x0000001f, 0x000007e0, 0x0000f800],
    rows: [row]
  });
  const { data } = await decodePng(await bmpToPng(bmp));
  assert.deepEqual([...data], [Math.round((3 * 255) / 31), Math.round((32 * 255) / 63), Math.round((20 * 255) / 31)]);
});

test("rejects malformed, truncated, compressed, and oversized BMP inputs", async () => {
  await assert.rejects(bmpToPng(Buffer.from("not a BMP file")), /not a BMP/);
  await assert.rejects(bmpToPng(Buffer.from([0x42, 0x4d, 0, 0, 0])), /truncated BMP header/);

  const validRow = bgrRow(
    [
      [1, 2, 3],
      [4, 5, 6],
      [7, 8, 9],
      [10, 11, 12]
    ],
    24
  );
  const valid = buildBmp({ width: 4, height: 4, bpp: 24, rows: [validRow, validRow, validRow, validRow] });
  await assert.rejects(bmpToPng(valid.subarray(0, valid.length - 12)), /truncated BMP pixel data/);
  await assert.rejects(bmpToPng(valid, { maxInputBytes: 20 }), /byte limit/);

  await assert.rejects(
    bmpToPng(valid, { maxPixels: 10 }),
    /pixel limit/
  );

  const rle = buildBmp({
    width: 2,
    height: 2,
    bpp: 8,
    palette: [[1, 2, 3]],
    compression: 1,
    rows: [Buffer.from([0, 0]), Buffer.from([0, 0])]
  });
  await assert.rejects(bmpToPng(rle), /RLE-compressed BMP/);

  const sixteen = buildBmp({
    width: 1,
    height: 1,
    bpp: 24,
    rows: [bgrRow([[1, 2, 3]], 24)]
  });
  sixteen.writeUInt16LE(16, 28);
  await assert.rejects(bmpToPng(sixteen), /16-bit BMP/);

  const huge = Buffer.alloc(54);
  huge.write("BM", 0, "ascii");
  huge.writeUInt32LE(54, 10);
  huge.writeUInt32LE(40, 14);
  huge.writeInt32LE(0x7fffffff, 18);
  huge.writeInt32LE(0x7fffffff, 22);
  huge.writeUInt16LE(1, 26);
  huge.writeUInt16LE(24, 28);
  await assert.rejects(bmpToPng(huge), /overflow|pixel limit/);

  const tooWide = Buffer.alloc(54);
  tooWide.write("BM", 0, "ascii");
  tooWide.writeUInt32LE(54, 10);
  tooWide.writeUInt32LE(40, 14);
  tooWide.writeInt32LE(20000, 18);
  tooWide.writeInt32LE(20000, 22);
  tooWide.writeUInt16LE(1, 26);
  tooWide.writeUInt16LE(24, 28);
  await assert.rejects(bmpToPng(tooWide), /pixel limit/);
});

test("rejects invalid palettes, masks, and header fields", async () => {
  const paletteBmp = buildBmp({
    width: 1,
    height: 1,
    bpp: 8,
    palette: [[1, 2, 3]],
    rows: [Buffer.from([2, 0, 0, 0])]
  });
  await assert.rejects(bmpToPng(paletteBmp), /palette index out of range/);

  const shortPalette = buildBmp({
    width: 1,
    height: 1,
    bpp: 8,
    palette: [[1, 2, 3]],
    rows: [Buffer.from([0, 0, 0, 0])]
  });
  shortPalette.writeUInt32LE(0, 46);
  shortPalette.writeUInt32LE(14 + 40 + 4, 10);
  await assert.rejects(bmpToPng(shortPalette), /truncated BMP palette/);

  const badHeader = buildBmp({
    width: 1,
    height: 1,
    bpp: 24,
    rows: [bgrRow([[1, 2, 3]], 24)]
  });
  badHeader.writeUInt32LE(12, 14);
  await assert.rejects(bmpToPng(badHeader), /unsupported BMP header size/);

  const badPlanes = buildBmp({
    width: 1,
    height: 1,
    bpp: 24,
    rows: [bgrRow([[1, 2, 3]], 24)]
  });
  badPlanes.writeUInt16LE(2, 26);
  await assert.rejects(bmpToPng(badPlanes), /plane count/);

  const emptyMask = buildBmp({
    width: 1,
    height: 1,
    bpp: 32,
    compression: 3,
    masks: [0, 0x0000ff00, 0x00ff0000],
    rows: [rgbaRow([[1, 2, 3]])]
  });
  await assert.rejects(bmpToPng(emptyMask), /empty red mask/);

  const badMask = buildBmp({
    width: 1,
    height: 1,
    bpp: 32,
    compression: 3,
    masks: [0x000000ff, 0x0000ff00, 0x00ff0000],
    rows: [rgbaRow([[1, 2, 3]])]
  });
  badMask.writeUInt32LE(0xf0f0f0f0, 54);
  await assert.rejects(bmpToPng(badMask), /non-contiguous red mask/);
});

test("isBmpFile and bmpToPngFromFile enforce the input limit before decoding", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "bmp-test-"));
  tempRoots.push(root);
  const bmpPath = path.join(root, "tiny.bmp");
  const bmp = buildBmp({
    width: 1,
    height: 1,
    bpp: 24,
    rows: [bgrRow([[9, 8, 7]], 24)]
  });
  await fs.writeFile(bmpPath, bmp);
  assert.equal(await isBmpFile(bmpPath), true);
  assert.equal(await isBmpFile(path.join(root, "missing.bmp")), false);
  const { data } = await decodePng(await bmpToPngFromFile(bmpPath));
  assert.deepEqual([...data], [9, 8, 7]);
  await assert.rejects(bmpToPngFromFile(bmpPath, { maxInputBytes: 10 }), /byte limit/);
});

test("BmpDecodeError is the public decoder error type", async () => {
  await assert.rejects(bmpToPng(Buffer.from("nope")), (error: unknown) => {
    assert.ok(error instanceof BmpDecodeError);
    return true;
  });
});
