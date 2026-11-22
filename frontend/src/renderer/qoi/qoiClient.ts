/**
 * Main-thread client for QOI tiles: fetch bytes, decode in a small worker pool
 * and hand back an `ImageBitmap` ready for `drawImage`. Workers keep pixel
 * decoding off the paint path — a cold QOI pyramid decodes concurrently with
 * rendering instead of blocking it.
 *
 * Falls back to a synchronous main-thread decode where workers (or
 * `createImageBitmap`) are unavailable.
 */
import { decodeQoi } from "shared/qoi";
import { authHeaders } from "../../api/client";

export interface QoiImage {
  /** Ready-to-draw source (`ImageBitmap`, canvas fallback). */
  image: CanvasImageSource;
  width: number;
  height: number;
  /** Free GPU/memory backing; call when the tile leaves the cache. */
  release(): void;
}

interface WorkerReply {
  id: number;
  ok: boolean;
  width?: number;
  height?: number;
  bitmap?: ImageBitmap;
  data?: ArrayBuffer;
  error?: string;
}

interface Job {
  id: number;
  buffer: ArrayBuffer;
  resolve: (image: QoiImage) => void;
  reject: (error: Error) => void;
}

interface Slot {
  worker: Worker;
  job: Job | null;
}

class QoiDecodePool {
  private readonly slots: Slot[] = [];
  private readonly queue: Job[] = [];
  private nextId = 1;

  constructor(size: number) {
    for (let i = 0; i < size; i += 1) {
      const slot: Slot = { worker: null as unknown as Worker, job: null };
      slot.worker = this.spawn(slot);
      this.slots.push(slot);
    }
  }

  decode(buffer: ArrayBuffer): Promise<QoiImage> {
    return new Promise((resolve, reject) => {
      this.queue.push({ id: this.nextId++, buffer, resolve, reject });
      this.pump();
    });
  }

  private spawn(slot: Slot): Worker {
    const worker = new Worker(new URL("./qoi.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (event: MessageEvent<WorkerReply>) => {
      const job = slot.job;
      slot.job = null;
      if (job && event.data.id === job.id) this.settle(job, event.data);
      this.pump();
    };
    worker.onerror = () => {
      const job = slot.job;
      slot.job = null;
      job?.reject(new Error("QOI decode worker failed"));
      worker.terminate();
      // A dead worker is replaced so the pool keeps serving later tiles.
      slot.worker = this.spawn(slot);
      this.pump();
    };
    return worker;
  }

  private pump(): void {
    for (const slot of this.slots) {
      if (slot.job || this.queue.length === 0) continue;
      const job = this.queue.shift()!;
      slot.job = job;
      slot.worker.postMessage({ id: job.id, buffer: job.buffer }, [job.buffer]);
    }
  }

  private settle(job: Job, reply: WorkerReply): void {
    if (!reply.ok) {
      job.reject(new Error(reply.error || "QOI decode failed"));
      return;
    }
    imageFromReply(reply).then(job.resolve, job.reject);
  }
}

let pool: QoiDecodePool | null | undefined;

function getPool(): QoiDecodePool | null {
  if (pool !== undefined) return pool;
  if (typeof Worker === "undefined") {
    pool = null;
    return pool;
  }
  try {
    const threads = typeof navigator !== "undefined" ? navigator.hardwareConcurrency ?? 4 : 4;
    pool = new QoiDecodePool(Math.max(1, Math.min(4, threads - 1)));
  } catch {
    pool = null;
  }
  return pool;
}

async function imageFromReply(reply: WorkerReply): Promise<QoiImage> {
  if (reply.bitmap) {
    const bitmap = reply.bitmap;
    return {
      image: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      release: () => bitmap.close()
    };
  }
  if (reply.data) {
    return rasterToQoiImage(new Uint8Array(reply.data), reply.width ?? 0, reply.height ?? 0);
  }
  throw new Error("QOI worker returned no pixels");
}

/** RGBA pixels → drawable image, preferring a GPU-backed `ImageBitmap`. */
export async function rasterToQoiImage(
  data: Uint8Array,
  width: number,
  height: number
): Promise<QoiImage> {
  // Copy into a plain-ArrayBuffer view; ImageData requires a non-shared buffer.
  const pixels = new Uint8ClampedArray(data.byteLength);
  pixels.set(data);
  const imageData = () => new ImageData(pixels, width, height);
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(imageData());
      return {
        image: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        release: () => bitmap.close()
      };
    } catch {
      /* fall through to the canvas fallback */
    }
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2D canvas context unavailable for QOI tile");
  ctx.putImageData(imageData(), 0, 0);
  return {
    image: canvas,
    width,
    height,
    release: () => {
      canvas.width = 0;
      canvas.height = 0;
    }
  };
}

function decodeOnMainThread(buffer: ArrayBuffer): Promise<QoiImage> {
  const decoded = decodeQoi(new Uint8Array(buffer));
  return rasterToQoiImage(decoded.data, decoded.width, decoded.height);
}

/** Decode an in-memory QOI stream (worker pool when available). */
export async function decodeQoiBuffer(buffer: ArrayBuffer): Promise<QoiImage> {
  const decodePool = getPool();
  if (decodePool) {
    try {
      return await decodePool.decode(buffer);
    } catch {
      // Corrupt stream or broken worker: the main-thread decode reports the
      // real error (or produces the same failure).
    }
  }
  return decodeOnMainThread(buffer);
}

/** Fetch a QOI tile and decode it off the paint path. */
export async function fetchQoiImage(url: string, signal?: AbortSignal): Promise<QoiImage> {
  const response = await fetch(url, { signal, headers: { ...authHeaders() } });
  if (!response.ok) {
    throw new Error(`QOI tile request failed (${response.status})`);
  }
  const buffer = await response.arrayBuffer();
  return decodeQoiBuffer(buffer);
}
