import { describe, expect, it } from "vitest";
import {
  renderInverseMappedBand,
  type RegistrationModel,
  type RgbaBuffer
} from "shared/registration";
import {
  DEFERRED_PREVIEW_MAX_EDGE,
  DeformedPreviewEngine,
  RegistrationWorkerSourceCache,
  deformedPreviewCacheKey,
  handleRegistrationWorkerRequest,
  previewDimensions,
  renderDeformedPreview,
  renderDeformedPreviewBand,
  renderDeformedPreviewChunked,
  type RegistrationWorkerRequest,
  type RegistrationWorkerResponse
} from "./registrationPreview";

function makeRgba(width: number, height: number): RgbaBuffer {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      data[i] = (x * 37 + 11) % 256;
      data[i + 1] = (y * 53 + 23) % 256;
      data[i + 2] = ((x + y) * 29 + 7) % 256;
      data[i + 3] = 255;
    }
  }
  return { width, height, data };
}

const translation: RegistrationModel = { kind: "translation", tx: 1.25, ty: -0.5 };
const affine: RegistrationModel = {
  kind: "affine",
  a: 1.02,
  b: 0.04,
  c: 5.5,
  d: -0.03,
  e: 0.98,
  f: -3.25
};

describe("registration preview engine math", () => {
  it("computes preview dimensions capped to max edge preserving aspect", () => {
    expect(previewDimensions(300, 200, 1024)).toEqual({ width: 300, height: 200, scale: 1 });
    const large = previewDimensions(2000, 1000, 1024);
    expect(large.width).toBe(1024);
    expect(large.height).toBe(512);
    expect(large.scale).toBeCloseTo(0.512, 6);
    const weird = previewDimensions(-5, NaN, 0);
    expect(weird.width).toBeGreaterThan(0);
    expect(weird.height).toBeGreaterThan(0);
  });

  it("matches the shared exact inverse renderer pixel for pixel at 1:1", () => {
    const source = makeRgba(8, 6);
    const result = renderDeformedPreview({
      source,
      model: affine,
      refWidth: 8,
      refHeight: 6,
      maxEdge: 1024,
      interpolation: "bilinear"
    });
    expect(result.aborted).toBe(false);
    expect(result.preview.width).toBe(8);
    expect(result.preview.height).toBe(6);

    const expected = {
      width: 8,
      height: 6,
      data: new Uint8Array(8 * 6 * 4)
    };
    renderInverseMappedBand(source, expected, affine, { interpolation: "bilinear" });
    expect(Array.from(result.preview.data)).toEqual(Array.from(expected.data));
    expect(result.written).toBeGreaterThan(0);
  });

  it("leaves pixels transparent outside the moving source", () => {
    const source = makeRgba(4, 4);
    const result = renderDeformedPreview({
      source,
      model: translation,
      refWidth: 4,
      refHeight: 4,
      interpolation: "nearest"
    });
    // Reference pixel (0,0) centre (0.5,0.5) maps to moving (-0.75, 1.0): outside.
    expect(Array.from(result.preview.data.slice(0, 4))).toEqual([0, 0, 0, 0]);
    const opaque = result.preview.data.some((_, index) => index % 4 === 3 && result.preview.data[index] > 0);
    expect(opaque).toBe(true);
  });

  it("scales preview source buffers into native moving coordinates", () => {
    // 2x2 source buffer representing a native 4x4 moving image, solid centre pixels.
    const data = new Uint8Array(2 * 2 * 4);
    for (let i = 0; i < 4; i++) {
      data[i * 4] = 10 + i * 20;
      data[i * 4 + 3] = 255;
    }
    const source: RgbaBuffer = { width: 2, height: 2, data };
    const identity: RegistrationModel = { kind: "translation", tx: 0, ty: 0 };
    const result = renderDeformedPreview({
      source,
      model: identity,
      refWidth: 32,
      refHeight: 32,
      maxEdge: 16,
      movingWidth: 32,
      movingHeight: 32,
      interpolation: "nearest"
    });
    expect(result.preview.width).toBe(16);
    expect(result.preview.height).toBe(16);
    // Preview pixel (0,0) centre maps to reference (1,1) -> buffer (0.0625,0.0625) -> pixel 0.
    expect(result.preview.data[0]).toBe(10);
    expect(result.preview.data[3]).toBe(255);
    // Preview pixel (15,15) centre maps to reference (31,31) -> buffer (1.9375,1.9375) -> pixel 3.
    const last = (15 * 16 + 15) * 4;
    expect(result.preview.data[last]).toBe(70);
    expect(result.preview.data[last + 3]).toBe(255);
  });

  it("banded rendering equals full rendering bit for bit", () => {
    const source = makeRgba(20, 16);
    const size = previewDimensions(20, 16, 1024);
    const full = renderDeformedPreview({
      source,
      model: affine,
      refWidth: 20,
      refHeight: 16,
      maxEdge: 1024
    });
    const banded = { width: size.width, height: size.height, data: new Uint8Array(size.width * size.height * 4) };
    for (let oy = 0; oy < size.height; oy += 5) {
      renderDeformedPreviewBand({
        source,
        output: banded,
        model: affine,
        refWidth: 20,
        refHeight: 16,
        originX: 0,
        originY: oy,
        width: size.width,
        height: 5
      });
    }
    expect(Array.from(banded.data)).toEqual(Array.from(full.preview.data));
  });

  it("aborts early when requested", () => {
    const source = makeRgba(8, 8);
    const result = renderDeformedPreview({
      source,
      model: affine,
      refWidth: 8,
      refHeight: 8,
      shouldAbort: () => true
    });
    expect(result.aborted).toBe(true);
    expect(result.written).toBe(0);
    expect(result.preview.data.every((value) => value === 0)).toBe(true);

    const band = renderDeformedPreviewBand({
      source,
      output: { width: 8, height: 8, data: new Uint8Array(8 * 8 * 4) },
      model: affine,
      refWidth: 8,
      refHeight: 8,
      shouldAbort: () => true
    });
    expect(band.aborted).toBe(true);
  });

  it("chunked main-thread rendering resolves the full preview", async () => {
    const source = makeRgba(16, 12);
    const result = await renderDeformedPreviewChunked({
      source,
      model: affine,
      refWidth: 16,
      refHeight: 12,
      maxEdge: 1024
    });
    expect(result).not.toBeNull();
    const sync = renderDeformedPreview({
      source,
      model: affine,
      refWidth: 16,
      refHeight: 12,
      maxEdge: 1024
    });
    expect(Array.from(result!.data)).toEqual(Array.from(sync.preview.data));

    const aborted = await renderDeformedPreviewChunked({
      source,
      model: affine,
      refWidth: 16,
      refHeight: 12,
      shouldAbort: () => true
    });
    expect(aborted).toBeNull();
  });

  it("builds stable cache keys that change with model and resolution", () => {
    const base = {
      sourceKey: "src-1",
      sourceWidth: 100,
      sourceHeight: 80,
      movingWidth: 400,
      movingHeight: 320,
      refWidth: 400,
      refHeight: 320,
      previewWidth: 400,
      previewHeight: 320,
      model: affine,
      interpolation: "bilinear" as const
    };
    const key = deformedPreviewCacheKey(base);
    expect(deformedPreviewCacheKey(base)).toBe(key);
    expect(deformedPreviewCacheKey({ ...base, model: translation })).not.toBe(key);
    expect(deformedPreviewCacheKey({ ...base, previewWidth: 200 })).not.toBe(key);
    expect(deformedPreviewCacheKey({ ...base, interpolation: "nearest" })).not.toBe(key);
    expect(DEFERRED_PREVIEW_MAX_EDGE).toBe(1024);
  });
});

class FakeWorker {
  onmessage: ((event: MessageEvent<RegistrationWorkerResponse>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  terminated = false;
  messages: RegistrationWorkerRequest[] = [];
  sourceMessages = 0;
  private readonly cache = new RegistrationWorkerSourceCache();
  private readonly clearSourceAfterResult: boolean;
  private readonly failWithRenderError: boolean;

  constructor(options: { clearSourceAfterResult?: boolean; failWithRenderError?: boolean } = {}) {
    this.clearSourceAfterResult = options.clearSourceAfterResult === true;
    this.failWithRenderError = options.failWithRenderError === true;
  }

  postMessage(message: RegistrationWorkerRequest, _transfer?: Transferable[]): void {
    this.messages.push(message);
    if (message.type === "source") this.sourceMessages += 1;
    queueMicrotask(() => {
      if (this.terminated) return;
      if (message.type === "render" && this.failWithRenderError) {
        this.onmessage?.({
          data: { type: "error", id: message.id, code: "render_error", message: "boom" }
        } as MessageEvent<RegistrationWorkerResponse>);
        return;
      }
      // Simulate structured clone / transfer: copy the payloads on receipt.
      const cloned: RegistrationWorkerRequest =
        message.type === "source"
          ? { ...message, data: message.data.slice(0) }
          : message;
      if (this.clearSourceAfterResult && cloned.type === "render") {
        // Force a source_missing reply once to exercise the retry path.
        const missingCheck = handleRegistrationWorkerRequest(cloned, this.cache);
        if (missingCheck.response?.type === "error") {
          this.onmessage?.({ data: missingCheck.response } as MessageEvent<RegistrationWorkerResponse>);
          return;
        }
        this.onmessage?.({ data: missingCheck.response! } as MessageEvent<RegistrationWorkerResponse>);
        this.cache.clear();
        return;
      }
      const { response } = handleRegistrationWorkerRequest(cloned, this.cache);
      if (response) {
        this.onmessage?.({ data: response } as MessageEvent<RegistrationWorkerResponse>);
      }
    });
  }

  terminate(): void {
    this.terminated = true;
  }
}

function fakeWorkerFactory(worker: FakeWorker): () => Worker {
  return () => worker as unknown as Worker;
}

describe("DeformedPreviewEngine", () => {
  it("falls back to the main thread when workers are unavailable and caches results", async () => {
    const engine = new DeformedPreviewEngine({ workerFactory: null, maxCacheEntries: 4 });
    expect(engine.usingWorker).toBe(false);
    const source = makeRgba(10, 8);
    const request = {
      sourceKey: "move",
      source,
      movingWidth: 10,
      movingHeight: 8,
      model: affine,
      refWidth: 10,
      refHeight: 8
    };
    const first = await engine.render(request);
    expect(first).not.toBeNull();
    expect(engine.cacheSize()).toBe(1);
    const second = await engine.render(request);
    expect(second).toBe(first);
    expect(engine.cacheSize()).toBe(1);

    await engine.render({ ...request, model: translation });
    expect(engine.cacheSize()).toBe(2);
    engine.dispose();
    expect(engine.cacheSize()).toBe(0);
  });

  it("evicts least-recently-used entries when the cache is bounded", async () => {
    const engine = new DeformedPreviewEngine({ workerFactory: null, maxCacheEntries: 1 });
    const source = makeRgba(8, 6);
    const base = {
      sourceKey: "move",
      source,
      movingWidth: 8,
      movingHeight: 6,
      refWidth: 8,
      refHeight: 6
    };
    const a = await engine.render({ ...base, model: affine });
    expect(engine.cacheSize()).toBe(1);
    await engine.render({ ...base, model: translation });
    expect(engine.cacheSize()).toBe(1);
    const aAgain = await engine.render({ ...base, model: affine });
    expect(firstNonNull(aAgain)).toEqual(firstNonNull(a));
    expect(engine.cacheSize()).toBe(1);
    engine.dispose();
  });

  it("returns null when the caller signal is already aborted", async () => {
    const engine = new DeformedPreviewEngine({ workerFactory: null });
    const controller = new AbortController();
    controller.abort();
    const result = await engine.render({
      sourceKey: "move",
      source: makeRgba(8, 6),
      movingWidth: 8,
      movingHeight: 6,
      model: affine,
      refWidth: 8,
      refHeight: 6,
      signal: controller.signal
    });
    expect(result).toBeNull();
    engine.dispose();
  });

  it("renders through a worker, sends each source buffer once and matches the sync renderer", async () => {
    const worker = new FakeWorker();
    const engine = new DeformedPreviewEngine({ workerFactory: fakeWorkerFactory(worker) });
    const source = makeRgba(12, 9);
    const base = {
      sourceKey: "move",
      source,
      movingWidth: 12,
      movingHeight: 9,
      refWidth: 12,
      refHeight: 9
    };
    const first = await engine.render({ ...base, model: affine });
    expect(first).not.toBeNull();
    expect(engine.usingWorker).toBe(true);
    expect(worker.sourceMessages).toBe(1);
    expect(worker.messages.filter((message) => message.type === "render")).toHaveLength(1);

    const second = await engine.render({ ...base, model: translation });
    expect(second).not.toBeNull();
    expect(worker.sourceMessages).toBe(1);
    expect(worker.messages.filter((message) => message.type === "render")).toHaveLength(2);

    const direct = renderDeformedPreview({
      source,
      model: affine,
      refWidth: 12,
      refHeight: 9,
      maxEdge: 1024
    });
    expect(Array.from(first!.data)).toEqual(Array.from(direct.preview.data));

    engine.dispose();
    expect(worker.terminated).toBe(true);
  });

  it("re-sends the source once when the worker reports source_missing", async () => {
    const worker = new FakeWorker({ clearSourceAfterResult: true });
    const engine = new DeformedPreviewEngine({ workerFactory: fakeWorkerFactory(worker) });
    const source = makeRgba(10, 8);
    const base = {
      sourceKey: "move",
      source,
      movingWidth: 10,
      movingHeight: 8,
      refWidth: 10,
      refHeight: 8
    };
    const first = await engine.render({ ...base, model: affine });
    expect(first).not.toBeNull();
    expect(worker.sourceMessages).toBe(1);
    const second = await engine.render({ ...base, model: translation });
    expect(second).not.toBeNull();
    // Worker cleared its cache after the first result, so the engine must
    // re-send the source after the source_missing error.
    expect(worker.sourceMessages).toBe(2);
    engine.dispose();
  });

  it("falls back to the main thread when the worker cannot render", async () => {
    const worker = new FakeWorker({ failWithRenderError: true });
    const engine = new DeformedPreviewEngine({ workerFactory: fakeWorkerFactory(worker) });
    const source = makeRgba(8, 6);
    const result = await engine.render({
      sourceKey: "move",
      source,
      movingWidth: 8,
      movingHeight: 6,
      model: affine,
      refWidth: 8,
      refHeight: 6
    });
    expect(result).not.toBeNull();
    const direct = renderDeformedPreview({
      source,
      model: affine,
      refWidth: 8,
      refHeight: 6
    });
    expect(Array.from(result!.data)).toEqual(Array.from(direct.preview.data));
    engine.dispose();
  });
});

function firstNonNull<T>(value: T | null): T {
  expect(value).not.toBeNull();
  return value as T;
}

describe("worker protocol helpers", () => {
  it("stores, evicts and reports missing sources", () => {
    const cache = new RegistrationWorkerSourceCache();
    for (let i = 0; i < 6; i++) {
      cache.put(`s${i}`, makeRgba(2, 2));
    }
    expect(cache.size()).toBe(4);
    expect(cache.get("s0")).toBeNull();
    expect(cache.get("s5")).not.toBeNull();

    const missing = handleRegistrationWorkerRequest(
      {
        type: "render",
        id: 7,
        sourceKey: "nope",
        model: affine,
        movingWidth: 4,
        movingHeight: 4,
        refWidth: 4,
        refHeight: 4,
        maxEdge: 1024,
        interpolation: "bilinear"
      },
      cache
    );
    expect(missing.response).toMatchObject({ type: "error", id: 7, code: "source_missing" });
  });

  it("handles source/result/drop messages and transfers the result buffer", () => {
    const cache = new RegistrationWorkerSourceCache();
    const source = makeRgba(6, 4);
    const sourceBuffer = source.data.buffer.slice(0) as ArrayBuffer;
    const stored = handleRegistrationWorkerRequest(
      {
        type: "source",
        sourceKey: "move",
        width: source.width,
        height: source.height,
        data: sourceBuffer
      },
      cache
    );
    expect(stored.response).toBeNull();
    expect(sourceBuffer.byteLength).toBe(6 * 4 * 4);

    const rendered = handleRegistrationWorkerRequest(
      {
        type: "render",
        id: 3,
        sourceKey: "move",
        model: affine,
        movingWidth: 6,
        movingHeight: 4,
        refWidth: 6,
        refHeight: 4,
        maxEdge: 1024,
        interpolation: "nearest"
      },
      cache
    );
    expect(rendered.response).toMatchObject({ type: "result", id: 3, width: 6, height: 4 });
    expect(rendered.transfer).toHaveLength(1);
    const response = rendered.response!;
    if (response.type === "result") {
      expect(response.data.byteLength).toBe(6 * 4 * 4);
      expect(response.elapsedMs).toBeGreaterThanOrEqual(0);
    }

    const dropped = handleRegistrationWorkerRequest({ type: "dropSources" }, cache);
    expect(dropped.response).toBeNull();
    expect(cache.size()).toBe(0);
  });
});
