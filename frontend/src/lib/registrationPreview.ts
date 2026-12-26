/**
 * Browser registration preview engine (Gate 3).
 *
 * Renders the moving image into a reference-frame RGBA preview by inverse
 * mapping through the shared registration math. The heavy loop can run in a
 * module Web Worker; when workers are unavailable (tests, CSP-restricted
 * shells) the same pure renderer runs chunked on the main thread.
 *
 * Pixel centres follow the shared `(i + 0.5, j + 0.5)` convention and preview
 * output pixel centres map to `(ox + 0.5) * refWidth / previewWidth` in native
 * reference coordinates, so an unscaled preview is bit-identical to the
 * backend's exact inverse renderer.
 */
import {
  invertRegistrationModel,
  modelFingerprint,
  sampleRgbaBuffer,
  type RegistrationInterpolation,
  type RegistrationModel,
  type RgbaBuffer
} from "shared/registration";

export interface DeformedPreview {
  width: number;
  height: number;
  /** Straight-alpha RGBA pixels in reference-frame preview orientation. */
  data: Uint8Array;
}

export interface PreviewDimensions {
  width: number;
  height: number;
  /** Preview pixels per native reference pixel (<= 1). */
  scale: number;
}

/** Fit a reference frame into a preview bitmap bounded by `maxEdge`. */
export function previewDimensions(
  refWidth: number,
  refHeight: number,
  maxEdge = 1024
): PreviewDimensions {
  const w = Math.max(1, Math.round(Number.isFinite(refWidth) ? refWidth : 1));
  const h = Math.max(1, Math.round(Number.isFinite(refHeight) ? refHeight : 1));
  const cap = Math.max(16, Math.round(Number.isFinite(maxEdge) ? maxEdge : 1024));
  const scale = Math.min(1, cap / Math.max(w, h));
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale)),
    scale
  };
}

export interface DeformedPreviewBandParams {
  /** Moving source buffer (may be a downscaled preview of the native image). */
  source: RgbaBuffer;
  /** Reference-frame preview output buffer (zero-initialised for transparency). */
  output: DeformedPreview;
  model: RegistrationModel;
  /** Native reference frame represented by `output`. */
  refWidth: number;
  refHeight: number;
  /** Native moving dimensions the model coordinates are expressed in. */
  movingWidth?: number;
  movingHeight?: number;
  originX?: number;
  originY?: number;
  width?: number;
  height?: number;
  interpolation?: RegistrationInterpolation;
  shouldAbort?: () => boolean;
}

export interface DeformedPreviewBandResult {
  written: number;
  aborted: boolean;
}

/**
 * Render one band of output rows by inverse mapping reference pixel centres
 * into the moving source buffer. Pixels outside the model domain or source
 * rect stay untouched (transparent on a zeroed buffer).
 */
export function renderDeformedPreviewBand(
  params: DeformedPreviewBandParams
): DeformedPreviewBandResult {
  const { source, output, model, refWidth, refHeight } = params;
  const outW = Math.max(1, output.width);
  const outH = Math.max(1, output.height);
  const movingWidth =
    typeof params.movingWidth === "number" && params.movingWidth > 0
      ? params.movingWidth
      : source.width;
  const movingHeight =
    typeof params.movingHeight === "number" && params.movingHeight > 0
      ? params.movingHeight
      : source.height;
  const ox0 = Math.max(0, Math.floor(params.originX ?? 0));
  const oy0 = Math.max(0, Math.floor(params.originY ?? 0));
  const bandW = Math.min(outW - ox0, Math.max(0, Math.round(params.width ?? outW - ox0)));
  const bandH = Math.min(outH - oy0, Math.max(0, Math.round(params.height ?? outH - oy0)));
  const interpolation = params.interpolation ?? "bilinear";
  const scaleSrcX = source.width / Math.max(1e-9, movingWidth);
  const scaleSrcY = source.height / Math.max(1e-9, movingHeight);
  const out = output.data;
  let written = 0;
  let aborted = false;

  if (!(bandW > 0) || !(bandH > 0) || !(source.width > 0) || !(source.height > 0)) {
    return { written, aborted };
  }

  for (let row = 0; row < bandH; row++) {
    if (params.shouldAbort && (row & 15) === 0 && params.shouldAbort()) {
      aborted = true;
      break;
    }
    const oy = oy0 + row;
    const refY = ((oy + 0.5) * refHeight) / outH;
    for (let col = 0; col < bandW; col++) {
      const ox = ox0 + col;
      const refX = ((ox + 0.5) * refWidth) / outW;
      const srcPoint = invertRegistrationModel(model, { x: refX, y: refY });
      if (!srcPoint) continue;
      const pixel = sampleRgbaBuffer(
        source,
        srcPoint.x * scaleSrcX,
        srcPoint.y * scaleSrcY,
        interpolation
      );
      if (!pixel) continue;
      const di = (oy * outW + ox) * 4;
      out[di] = pixel[0];
      out[di + 1] = pixel[1];
      out[di + 2] = pixel[2];
      out[di + 3] = pixel[3];
      if (pixel[3] > 0) written++;
    }
  }
  return { written, aborted };
}

export interface RenderDeformedPreviewParams {
  source: RgbaBuffer;
  model: RegistrationModel;
  refWidth: number;
  refHeight: number;
  maxEdge?: number;
  movingWidth?: number;
  movingHeight?: number;
  interpolation?: RegistrationInterpolation;
  shouldAbort?: () => boolean;
}

export interface RenderDeformedPreviewResult {
  preview: DeformedPreview;
  written: number;
  aborted: boolean;
}

/** Synchronously render the full deformed preview at preview resolution. */
export function renderDeformedPreview(
  params: RenderDeformedPreviewParams
): RenderDeformedPreviewResult {
  const size = previewDimensions(params.refWidth, params.refHeight, params.maxEdge ?? 1024);
  const output: DeformedPreview = {
    width: size.width,
    height: size.height,
    data: new Uint8Array(size.width * size.height * 4)
  };
  const result = renderDeformedPreviewBand({
    source: params.source,
    output,
    model: params.model,
    refWidth: params.refWidth,
    refHeight: params.refHeight,
    movingWidth: params.movingWidth,
    movingHeight: params.movingHeight,
    interpolation: params.interpolation,
    shouldAbort: params.shouldAbort
  });
  return { preview: output, ...result };
}

/**
 * Main-thread fallback: render in bands with a macrotask yield between bands
 * so zooming/panning stays responsive. Returns null when aborted.
 */
export async function renderDeformedPreviewChunked(
  params: RenderDeformedPreviewParams
): Promise<DeformedPreview | null> {
  const size = previewDimensions(params.refWidth, params.refHeight, params.maxEdge ?? 1024);
  const output: DeformedPreview = {
    width: size.width,
    height: size.height,
    data: new Uint8Array(size.width * size.height * 4)
  };
  const bandRows = Math.max(16, Math.ceil(size.height / 8));
  let row = 0;
  while (row < size.height) {
    if (params.shouldAbort?.()) return null;
    const rows = Math.min(bandRows, size.height - row);
    renderDeformedPreviewBand({
      source: params.source,
      output,
      model: params.model,
      refWidth: params.refWidth,
      refHeight: params.refHeight,
      movingWidth: params.movingWidth,
      movingHeight: params.movingHeight,
      originX: 0,
      originY: row,
      width: size.width,
      height: rows,
      interpolation: params.interpolation
    });
    row += rows;
    if (row < size.height && typeof setTimeout === "function") {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }
  if (params.shouldAbort?.()) return null;
  return output;
}

// ---- Worker protocol ----

export interface RegistrationWorkerSourceMessage {
  type: "source";
  sourceKey: string;
  width: number;
  height: number;
  data: ArrayBuffer;
}

export interface RegistrationWorkerRenderMessage {
  type: "render";
  id: number;
  sourceKey: string;
  model: RegistrationModel;
  movingWidth: number;
  movingHeight: number;
  refWidth: number;
  refHeight: number;
  maxEdge: number;
  interpolation: RegistrationInterpolation;
}

export interface RegistrationWorkerDropMessage {
  type: "dropSources";
}

export type RegistrationWorkerRequest =
  | RegistrationWorkerSourceMessage
  | RegistrationWorkerRenderMessage
  | RegistrationWorkerDropMessage;

export interface RegistrationWorkerResultMessage {
  type: "result";
  id: number;
  width: number;
  height: number;
  data: ArrayBuffer;
  elapsedMs: number;
}

export interface RegistrationWorkerErrorMessage {
  type: "error";
  id: number;
  code: string;
  message: string;
}

export type RegistrationWorkerResponse =
  | RegistrationWorkerResultMessage
  | RegistrationWorkerErrorMessage;

/** Max source buffers kept inside the worker (LRU). */
export const REGISTRATION_WORKER_MAX_SOURCES = 4;
/** Max cached RGBA bytes inside the worker (64 MiB). */
export const REGISTRATION_WORKER_MAX_SOURCE_BYTES = 64 * 1024 * 1024;

export class RegistrationWorkerSourceCache {
  private entries = new Map<string, RgbaBuffer>();
  private totalBytes = 0;

  put(key: string, buffer: RgbaBuffer): void {
    const existing = this.entries.get(key);
    if (existing) {
      this.totalBytes -= existing.data.byteLength;
      this.entries.delete(key);
    }
    this.entries.set(key, buffer);
    this.totalBytes += buffer.data.byteLength;
    while (
      this.entries.size > REGISTRATION_WORKER_MAX_SOURCES ||
      this.totalBytes > REGISTRATION_WORKER_MAX_SOURCE_BYTES
    ) {
      const oldestKey = this.entries.keys().next().value as string | undefined;
      if (oldestKey === undefined) break;
      const oldest = this.entries.get(oldestKey);
      this.entries.delete(oldestKey);
      if (oldest) this.totalBytes -= oldest.data.byteLength;
    }
  }

  get(key: string): RgbaBuffer | null {
    const value = this.entries.get(key);
    if (!value) return null;
    this.entries.delete(key);
    this.entries.set(key, value);
    return value;
  }

  clear(): void {
    this.entries.clear();
    this.totalBytes = 0;
  }

  size(): number {
    return this.entries.size;
  }
}

/**
 * Pure worker message processor. Exported so the worker entry and tests share
 * the exact same protocol handling.
 */
export function handleRegistrationWorkerRequest(
  request: RegistrationWorkerRequest,
  sources: RegistrationWorkerSourceCache
): { response: RegistrationWorkerResponse | null; transfer: Transferable[] } {
  if (request.type === "dropSources") {
    sources.clear();
    return { response: null, transfer: [] };
  }
  if (request.type === "source") {
    sources.put(request.sourceKey, {
      width: request.width,
      height: request.height,
      data: new Uint8Array(request.data)
    });
    return { response: null, transfer: [] };
  }
  const started = Date.now();
  try {
    const source = sources.get(request.sourceKey);
    if (!source) {
      return {
        response: {
          type: "error",
          id: request.id,
          code: "source_missing",
          message: "source_missing"
        },
        transfer: []
      };
    }
    const result = renderDeformedPreview({
      source,
      model: request.model,
      refWidth: request.refWidth,
      refHeight: request.refHeight,
      maxEdge: request.maxEdge,
      movingWidth: request.movingWidth,
      movingHeight: request.movingHeight,
      interpolation: request.interpolation
    });
    const buffer = result.preview.data.buffer.slice(
      result.preview.data.byteOffset,
      result.preview.data.byteOffset + result.preview.data.byteLength
    ) as ArrayBuffer;
    return {
      response: {
        type: "result",
        id: request.id,
        width: result.preview.width,
        height: result.preview.height,
        data: buffer,
        elapsedMs: Date.now() - started
      },
      transfer: [buffer]
    };
  } catch (error) {
    return {
      response: {
        type: "error",
        id: request.id,
        code: "render_error",
        message: (error as Error)?.message ?? String(error)
      },
      transfer: []
    };
  }
}

// ---- Main-thread engine ----

export interface DeformedPreviewRequest {
  sourceKey: string;
  source: RgbaBuffer;
  /** Native moving image dimensions the model coordinates refer to. */
  movingWidth: number;
  movingHeight: number;
  model: RegistrationModel;
  /** Native reference frame dimensions. */
  refWidth: number;
  refHeight: number;
  maxEdge?: number;
  interpolation?: RegistrationInterpolation;
  signal?: AbortSignal;
}

export interface DeformedPreviewEngineOptions {
  /** Preview max edge in pixels (default 1024). */
  maxEdge?: number;
  maxCacheEntries?: number;
  maxCacheBytes?: number;
  /** Custom worker factory; return null to disable workers. */
  workerFactory?: (() => Worker | null) | null;
}

export const DEFERRED_PREVIEW_MAX_EDGE = 1024;
export const DEFERRED_PREVIEW_CACHE_ENTRIES = 12;
export const DEFERRED_PREVIEW_CACHE_BYTES = 64 * 1024 * 1024;

export function deformedPreviewCacheKey(input: {
  sourceKey: string;
  sourceWidth: number;
  sourceHeight: number;
  movingWidth: number;
  movingHeight: number;
  refWidth: number;
  refHeight: number;
  previewWidth: number;
  previewHeight: number;
  model: RegistrationModel;
  interpolation: RegistrationInterpolation;
}): string {
  const modelKey = modelFingerprint(input.model);
  return [
    input.sourceKey,
    `${input.sourceWidth}x${input.sourceHeight}`,
    `${input.movingWidth}x${input.movingHeight}`,
    `${input.refWidth}x${input.refHeight}->${input.previewWidth}x${input.previewHeight}`,
    input.interpolation,
    modelKey
  ].join("|");
}

function defaultWorkerFactory(): Worker | null {
  if (typeof Worker === "undefined") return null;
  try {
    return new Worker(new URL("../workers/registrationPreview.worker.ts", import.meta.url), {
      type: "module"
    });
  } catch {
    return null;
  }
}

interface PendingWorkerRequest {
  resolve: (value: DeformedPreview) => void;
  reject: (reason: Error) => void;
  sourceKey: string;
  render: Omit<RegistrationWorkerRenderMessage, "type" | "id">;
}

/**
 * Bounded LRU cache + worker dispatcher for deformed moving previews.
 * Requests are keyed by source identity, model fingerprint and preview
 * resolution. When the worker is unavailable or fails, the same pure renderer
 * runs chunked on the main thread.
 */
export class DeformedPreviewEngine {
  private readonly maxEdge: number;
  private readonly maxCacheEntries: number;
  private readonly maxCacheBytes: number;
  private readonly workerFactoryOption: (() => Worker | null) | null | undefined;
  private worker: Worker | null = null;
  private workerFailed = false;
  private workerInit = false;
  private nextRequestId = 1;
  private readonly pending = new Map<number, PendingWorkerRequest>();
  private readonly workerSources = new Map<
    string,
    { ref: RgbaBuffer; width: number; height: number }
  >();
  private readonly cache = new Map<string, DeformedPreview>();
  private cacheBytes = 0;
  private readonly inflight = new Map<string, Promise<DeformedPreview | null>>();

  constructor(options: DeformedPreviewEngineOptions = {}) {
    this.maxEdge = options.maxEdge ?? DEFERRED_PREVIEW_MAX_EDGE;
    this.maxCacheEntries = Math.max(1, options.maxCacheEntries ?? DEFERRED_PREVIEW_CACHE_ENTRIES);
    this.maxCacheBytes = Math.max(1, options.maxCacheBytes ?? DEFERRED_PREVIEW_CACHE_BYTES);
    this.workerFactoryOption = options.workerFactory;
  }

  get usingWorker(): boolean {
    return this.worker !== null && !this.workerFailed;
  }

  cacheSize(): number {
    return this.cache.size;
  }

  clearCache(): void {
    this.cache.clear();
    this.cacheBytes = 0;
  }

  private ensureWorker(): Worker | null {
    if (this.workerFailed) return null;
    if (this.worker) return this.worker;
    if (this.workerInit) return this.worker;
    this.workerInit = true;
    let created: Worker | null = null;
    try {
      if (this.workerFactoryOption === null) created = null;
      else if (typeof this.workerFactoryOption === "function")
        created = this.workerFactoryOption();
      else created = defaultWorkerFactory();
    } catch {
      created = null;
    }
    if (!created) return null;
    this.worker = created;
    created.onmessage = (event: MessageEvent<RegistrationWorkerResponse>) => {
      this.handleWorkerMessage(event.data);
    };
    created.onerror = () => {
      this.workerFailed = true;
      const error = new Error("registration_worker_error");
      for (const pending of this.pending.values()) pending.reject(error);
      this.pending.clear();
      this.workerSources.clear();
    };
    return created;
  }

  private handleWorkerMessage(message: RegistrationWorkerResponse): void {
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    if (message.type === "result") {
      pending.resolve({
        width: message.width,
        height: message.height,
        data: new Uint8Array(message.data)
      });
      return;
    }
    if (message.code === "source_missing") {
      // Worker evicted the source buffer; forget our cached registration so
      // the retry re-sends it.
      this.workerSources.delete(pending.sourceKey);
    }
    pending.reject(Object.assign(new Error(message.message), { code: message.code }));
  }

  private postWorker(message: RegistrationWorkerRequest, transfer?: Transferable[]): void {
    if (!this.worker) return;
    if (transfer && transfer.length) this.worker.postMessage(message, transfer);
    else this.worker.postMessage(message);
  }

  private ensureWorkerSource(sourceKey: string, source: RgbaBuffer): void {
    const known = this.workerSources.get(sourceKey);
    if (
      known &&
      known.ref === source &&
      known.width === source.width &&
      known.height === source.height
    ) {
      return;
    }
    const copy = new Uint8Array(source.data.byteLength);
    copy.set(source.data);
    this.postWorker(
      {
        type: "source",
        sourceKey,
        width: source.width,
        height: source.height,
        data: copy.buffer
      },
      [copy.buffer]
    );
    this.workerSources.set(sourceKey, {
      ref: source,
      width: source.width,
      height: source.height
    });
  }

  private requestWorkerRender(
    render: Omit<RegistrationWorkerRenderMessage, "type" | "id">,
    source: RgbaBuffer
  ): Promise<DeformedPreview> {
    const worker = this.ensureWorker();
    if (!worker) return Promise.reject(new Error("worker_unavailable"));
    this.ensureWorkerSource(render.sourceKey, source);
    const id = this.nextRequestId++;
    return new Promise<DeformedPreview>((resolve, reject) => {
      this.pending.set(id, {
        resolve,
        reject,
        sourceKey: render.sourceKey,
        render
      });
      this.postWorker({ type: "render", id, ...render });
    });
  }

  private cacheGet(key: string): DeformedPreview | null {
    const value = this.cache.get(key);
    if (!value) return null;
    this.cache.delete(key);
    this.cache.set(key, value);
    return value;
  }

  private cachePut(key: string, value: DeformedPreview): void {
    const existing = this.cache.get(key);
    if (existing) {
      this.cacheBytes -= existing.data.byteLength;
      this.cache.delete(key);
    }
    this.cache.set(key, value);
    this.cacheBytes += value.data.byteLength;
    while (
      this.cache.size > this.maxCacheEntries ||
      this.cacheBytes > this.maxCacheBytes
    ) {
      const oldestKey = this.cache.keys().next().value as string | undefined;
      if (oldestKey === undefined) break;
      const oldest = this.cache.get(oldestKey);
      this.cache.delete(oldestKey);
      if (oldest) this.cacheBytes -= oldest.data.byteLength;
    }
  }

  async render(request: DeformedPreviewRequest): Promise<DeformedPreview | null> {
    if (request.signal?.aborted) return null;
    const maxEdge = request.maxEdge ?? this.maxEdge;
    const interpolation = request.interpolation ?? "bilinear";
    const size = previewDimensions(request.refWidth, request.refHeight, maxEdge);
    const key = deformedPreviewCacheKey({
      sourceKey: request.sourceKey,
      sourceWidth: request.source.width,
      sourceHeight: request.source.height,
      movingWidth: request.movingWidth,
      movingHeight: request.movingHeight,
      refWidth: request.refWidth,
      refHeight: request.refHeight,
      previewWidth: size.width,
      previewHeight: size.height,
      model: request.model,
      interpolation
    });
    const cached = this.cacheGet(key);
    if (cached) return request.signal?.aborted ? null : cached;
    const existing = this.inflight.get(key);
    if (existing) {
      const value = await existing;
      return request.signal?.aborted ? null : value;
    }
    const promise = this.renderUncached(request, key, maxEdge, interpolation).finally(() => {
      this.inflight.delete(key);
    });
    this.inflight.set(key, promise);
    return promise;
  }

  private async renderUncached(
    request: DeformedPreviewRequest,
    key: string,
    maxEdge: number,
    interpolation: RegistrationInterpolation
  ): Promise<DeformedPreview | null> {
    const renderMessage: Omit<RegistrationWorkerRenderMessage, "type" | "id"> = {
      sourceKey: request.sourceKey,
      model: request.model,
      movingWidth: request.movingWidth,
      movingHeight: request.movingHeight,
      refWidth: request.refWidth,
      refHeight: request.refHeight,
      maxEdge,
      interpolation
    };
    if (!this.workerFailed) {
      let lastError: unknown = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const preview = await this.requestWorkerRender(renderMessage, request.source);
          this.cachePut(key, preview);
          return preview;
        } catch (error) {
          lastError = error;
          const code = (error as { code?: string } | null)?.code;
          if (code === "source_missing" && attempt === 0) {
            continue;
          }
          if (code === "render_error") {
            // The worker ran but failed to render this model; do not loop,
            // fall back once on the main thread.
            break;
          }
          // Worker infrastructure failure: disable workers and fall back.
          this.workerFailed = true;
          break;
        }
      }
      if (lastError && (lastError as { code?: string }).code === "source_missing") {
        this.workerFailed = true;
      }
    }
    const preview = await renderDeformedPreviewChunked({
      source: request.source,
      model: request.model,
      refWidth: request.refWidth,
      refHeight: request.refHeight,
      movingWidth: request.movingWidth,
      movingHeight: request.movingHeight,
      maxEdge,
      interpolation,
      shouldAbort: () => request.signal?.aborted === true
    });
    if (!preview) return null;
    this.cachePut(key, preview);
    return preview;
  }

  dispose(): void {
    const error = new Error("registration_preview_disposed");
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
    this.workerSources.clear();
    if (this.worker) {
      try {
        this.worker.onmessage = null;
        this.worker.onerror = null;
        this.worker.terminate();
      } catch {
        // Ignore termination errors on already-closed workers.
      }
    }
    this.worker = null;
    this.workerFailed = true;
    this.cache.clear();
    this.cacheBytes = 0;
  }
}

/**
 * Read an image preview into a straight-alpha RGBA buffer. Returns null in
 * environments without a DOM canvas. Dimensions are capped at `maxEdge`.
 */
export function rasterizePreviewImage(
  image: CanvasImageSource,
  width: number,
  height: number,
  maxEdge = 1024
): RgbaBuffer | null {
  if (typeof document === "undefined") return null;
  const srcW = Math.max(1, Math.round(width));
  const srcH = Math.max(1, Math.round(height));
  const scale = Math.min(1, Math.max(1, maxEdge) / Math.max(srcW, srcH));
  const w = Math.max(1, Math.round(srcW * scale));
  const h = Math.max(1, Math.round(srcH * scale));
  try {
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(image, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h).data;
    return { width: w, height: h, data: new Uint8Array(data.buffer.slice(0)) };
  } catch {
    return null;
  }
}
