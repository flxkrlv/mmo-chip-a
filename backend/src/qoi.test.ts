import assert from "node:assert/strict";
import test from "node:test";
import { decodeQoi, encodeQoi, isQoi, readQoiHeader } from "shared/qoi";

/** Deterministic byte fill (an LCG keeps the test reproducible). */
function fill(data: Uint8Array, seed: number): void {
  let state = seed >>> 0;
  for (let i = 0; i < data.length; i += 1) {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    data[i] = state >>> 24;
  }
}

function toRgba(pixels: Uint8Array, channels: 3 | 4): Uint8Array {
  if (channels === 4) return pixels;
  const out = new Uint8Array((pixels.length / 3) * 4);
  for (let i = 0, s = 0, d = 0; s < pixels.length; i += 4, s += 3, d += 4) {
    out[i] = pixels[s]!;
    out[i + 1] = pixels[s + 1]!;
    out[i + 2] = pixels[s + 2]!;
    out[i + 3] = 255;
  }
  return out;
}

test("QOI roundtrips RGB pixels exactly", () => {
  const width = 97;
  const height = 61;
  const pixels = new Uint8Array(width * height * 3);
  fill(pixels, 1);
  const encoded = encodeQoi(pixels, width, height, 3);
  assert.equal(readQoiHeader(encoded)?.width, width);
  assert.equal(readQoiHeader(encoded)?.channels, 3);
  const decoded = decodeQoi(encoded);
  assert.equal(decoded.width, width);
  assert.equal(decoded.height, height);
  assert.equal(decoded.channels, 3);
  assert.deepEqual(decoded.data, toRgba(pixels, 3));
});

test("QOI roundtrips RGBA pixels including varied alpha", () => {
  const width = 64;
  const height = 64;
  const pixels = new Uint8Array(width * height * 4);
  fill(pixels, 2);
  // Force every alpha value so RGB-only optimizations must not kick in.
  for (let i = 0; i < width * height; i += 1) {
    pixels[i * 4 + 3] = (i * 5) % 256;
  }
  const encoded = encodeQoi(pixels, width, height, 4);
  assert.equal(readQoiHeader(encoded)?.channels, 4);
  const decoded = decodeQoi(encoded);
  assert.deepEqual(decoded.data, pixels);
});

test("QOI runs compress flat images and decode identically", () => {
  const width = 1000;
  const height = 1000;
  const pixels = new Uint8Array(width * height * 3);
  for (let i = 0; i < pixels.length; i += 3) {
    pixels[i] = 12;
    pixels[i + 1] = 200;
    pixels[i + 2] = 90;
  }
  const encoded = encodeQoi(pixels, width, height, 3);
  // Runs of 62 pixels each: the stream must be far smaller than the raw RGB.
  assert.ok(encoded.length < width * height, "flat image should compress hard");
  const decoded = decodeQoi(encoded);
  assert.deepEqual(decoded.data, toRgba(pixels, 3));
});

test("QOI keeps the running index across chunks (gradient pattern)", () => {
  const width = 512;
  const height = 8;
  const pixels = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 3;
      pixels[i] = (x * 2) % 256;
      pixels[i + 1] = (x + y) % 256;
      pixels[i + 2] = 77;
    }
  }
  const decoded = decodeQoi(encodeQoi(pixels, width, height, 3));
  assert.deepEqual(decoded.data, toRgba(pixels, 3));
});

test("QOI header parsing rejects non-QOI and malformed buffers", () => {
  assert.equal(isQoi(new Uint8Array(4)), false);
  // Bad channel count.
  assert.equal(
    readQoiHeader(new Uint8Array([0x71, 0x6f, 0x69, 0x66, 0, 0, 0, 1, 0, 0, 0, 1, 5, 0])),
    null
  );
  assert.equal(
    readQoiHeader(new Uint8Array([0x71, 0x6f, 0x69, 0x66, 0, 0, 0, 0, 0, 0, 0, 1, 3, 0])),
    null
  );
  // Valid 1×1 RGB header (plus its end marker).
  const header = readQoiHeader(
    new Uint8Array([0x71, 0x6f, 0x69, 0x66, 0, 0, 0, 1, 0, 0, 0, 1, 3, 0, 0, 0, 0, 0, 0, 0, 0, 1])
  );
  assert.ok(header);
  assert.equal(header.width, 1);
  assert.equal(header.height, 1);
  assert.equal(header.channels, 3);
});

test("QOI decoder rejects truncated streams", () => {
  const pixels = new Uint8Array(32 * 32 * 3);
  fill(pixels, 7);
  const encoded = encodeQoi(pixels, 32, 32, 3);
  // Header + a couple of bytes cannot decode 1024 pixels.
  assert.throws(() => decodeQoi(encoded.subarray(0, 16)));
  assert.throws(() => decodeQoi(new Uint8Array(10)));
});
