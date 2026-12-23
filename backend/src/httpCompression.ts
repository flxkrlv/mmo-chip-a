/**
 * httpCompression.ts — asynchronous HTTP compression for JSON and prebuilt
 * static assets (F017).
 *
 * - JSON responses >= JSON_MIN_BYTES are compressed with Brotli (quality 4)
 *   or gzip (level 6) via the async zlib APIs, honouring Accept-Encoding
 *   q-values. Small, already-encoded and non-negotiable responses pass through.
 * - Static text assets are compressed on demand and memoised in a bounded LRU
 *   keyed by path + mtime + size + encoding. Identities (no accepted encoding)
 *   fall through to express.static.
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import {
  brotliCompress,
  constants as zlibConstants,
  gzip
} from "node:zlib";
import type { Request, RequestHandler, Response } from "express";

const brotliCompressAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

export const JSON_MIN_BYTES = 1024;
export const STATIC_MIN_BYTES = 1024;
const BROTLI_QUALITY = 4;
const GZIP_LEVEL = 6;

export type ContentEncoding = "br" | "gzip";

export interface CompressionOptions {
  jsonMinBytes?: number;
  staticMinBytes?: number;
  staticCacheMaxEntries?: number;
  staticCacheMaxBytes?: number;
  staticCacheMaxEntryBytes?: number;
}

function parseQ(params: string[]): number {
  for (const param of params) {
    const [key, value] = param.split("=").map((part) => part.trim());
    if (key?.toLowerCase() !== "q" || value === undefined) continue;
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return 0;
    return Math.min(1, Math.max(0, parsed));
  }
  return 1;
}

/**
 * Parse Accept-Encoding and pick `br` or `gzip`. Missing coding inherits the
 * wildcard weight; explicit `q=0` overrides the wildcard. Ties prefer br.
 */
export function selectEncoding(
  header: string | string[] | undefined
): ContentEncoding | null {
  if (!header) return null;
  const raw = Array.isArray(header) ? header.join(",") : header;
  if (!raw.trim()) return null;

  const weights = new Map<string, number>();
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const [name, ...params] = trimmed.split(";");
    const coding = name.trim().toLowerCase();
    if (!coding) continue;
    weights.set(coding, parseQ(params));
  }

  const wildcard = weights.get("*");
  const weightFor = (coding: string): number => {
    if (weights.has(coding)) return weights.get(coding) ?? 0;
    return wildcard ?? 0;
  };

  const brQ = weightFor("br");
  const gzipQ = Math.max(weightFor("gzip"), weightFor("x-gzip"));
  if (brQ <= 0 && gzipQ <= 0) return null;
  if (brQ >= gzipQ) return "br";
  return "gzip";
}

export function compressBuffer(
  input: Buffer,
  encoding: ContentEncoding
): Promise<Buffer> {
  if (encoding === "br") {
    return brotliCompressAsync(input, {
      params: {
        [zlibConstants.BROTLI_PARAM_QUALITY]: BROTLI_QUALITY
      }
    });
  }
  return gzipAsync(input, { level: GZIP_LEVEL });
}

function appendVary(response: Response, value = "Accept-Encoding"): void {
  const current = response.getHeader("Vary");
  if (!current) {
    response.setHeader("Vary", value);
    return;
  }
  const list = Array.isArray(current) ? current.join(",") : String(current);
  if (list.split(",").some((part) => part.trim().toLowerCase() === value.toLowerCase())) {
    return;
  }
  if (list.trim() === "*") return;
  response.setHeader("Vary", `${list}, ${value}`);
}

function weakEtagMatches(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  const strip = (value: string) => value.trim().replace(/^W\//, "");
  const target = strip(etag);
  return header
    .split(",")
    .map((part) => part.trim())
    .some((part) => part === "*" || strip(part) === target);
}

/**
 * Overrides response.json so JSON payloads are gzip/br compressed without
 * blocking the event loop. Vary: Accept-Encoding is set on every JSON response
 * that negotiates compression, so shared caches keep encodings apart.
 */
export function createJsonCompressionMiddleware(
  options: Pick<CompressionOptions, "jsonMinBytes"> = {}
): RequestHandler {
  const minBytes = options.jsonMinBytes ?? JSON_MIN_BYTES;

  return (request, response, next) => {
    const originalJson = response.json.bind(response) as (body: unknown) => Response;

    response.json = ((body: unknown): Response => {
      let serialized: string | undefined;
      try {
        serialized = JSON.stringify(body);
      } catch {
        // Preserve Express's normal serialization error handling.
        return originalJson(body);
      }
      if (serialized === undefined) return originalJson(body);

      if (response.headersSent) return originalJson(body);
      if (response.getHeader("Content-Encoding")) return originalJson(body);

      const encoding = selectEncoding(request.headers["accept-encoding"]);
      appendVary(response);
      if (!encoding) return originalJson(body);

      const bytes = Buffer.byteLength(serialized);
      if (bytes < minBytes) return originalJson(body);

      const payload = Buffer.from(serialized);
      void compressBuffer(payload, encoding)
        .then((compressed) => {
          if (response.headersSent || response.writableEnded) return;
          if (response.getHeader("Content-Encoding")) {
            originalJson(body);
            return;
          }
          response.setHeader("Content-Type", "application/json; charset=utf-8");
          response.setHeader("Content-Encoding", encoding);
          response.setHeader("Content-Length", String(compressed.length));
          response.send(compressed);
        })
        .catch(() => {
          if (!response.headersSent && !response.writableEnded) {
            originalJson(body);
          }
        });

      return response;
    }) as Response["json"];

    next();
  };
}

const STATIC_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm"
};

interface StaticCacheEntry {
  key: string;
  bytes: number;
  promise: Promise<Buffer>;
}

class StaticCompressionCache {
  private readonly entries = new Map<string, StaticCacheEntry>();
  private totalBytes = 0;
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private readonly maxEntryBytes: number;

  constructor(maxEntries: number, maxBytes: number, maxEntryBytes: number) {
    this.maxEntries = maxEntries;
    this.maxBytes = maxBytes;
    this.maxEntryBytes = maxEntryBytes;
  }

  get(key: string): Promise<Buffer> | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.promise;
  }

  set(key: string, promise: Promise<Buffer>, bytes: number): void {
    if (bytes > this.maxEntryBytes || this.maxEntries <= 0) return;
    const existing = this.entries.get(key);
    if (existing) {
      this.totalBytes -= existing.bytes;
      this.entries.delete(key);
    }
    const entry: StaticCacheEntry = { key, bytes, promise };
    this.entries.set(key, entry);
    this.totalBytes += bytes;
    while (this.entries.size > this.maxEntries || this.totalBytes > this.maxBytes) {
      const oldest = this.entries.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      const evicted = this.entries.get(oldest);
      this.entries.delete(oldest);
      if (evicted) this.totalBytes -= evicted.bytes;
    }
  }

  delete(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    this.totalBytes -= entry.bytes;
  }

  clear(): void {
    this.entries.clear();
    this.totalBytes = 0;
  }

  get size(): number {
    return this.entries.size;
  }

  get bytes(): number {
    return this.totalBytes;
  }
}

/** Static compression middleware; identity requests fall through untouched. */
export function createStaticCompressionMiddleware(
  distDir: string,
  options: CompressionOptions = {}
): RequestHandler {
  const root = path.resolve(distDir);
  const minBytes = options.staticMinBytes ?? STATIC_MIN_BYTES;
  const cache = new StaticCompressionCache(
    options.staticCacheMaxEntries ?? 64,
    options.staticCacheMaxBytes ?? 32 * 1024 * 1024,
    options.staticCacheMaxEntryBytes ?? 8 * 1024 * 1024
  );

  return (request, response, next) => {
    if (request.method !== "GET" && request.method !== "HEAD") return next();
    const encoding = selectEncoding(request.headers["accept-encoding"]);
    if (!encoding) return next();

    let pathname: string;
    try {
      pathname = decodeURIComponent(request.path);
    } catch {
      return next();
    }
    const filePath = path.resolve(root, `.${pathname}`);
    if (filePath !== root && !filePath.startsWith(root + path.sep)) return next();
    const contentType = STATIC_TYPES[path.extname(filePath).toLowerCase()];
    if (!contentType) return next();

    void (async () => {
      let stat;
      try {
        stat = await fs.stat(filePath);
      } catch {
        return next();
      }
      if (!stat.isFile() || stat.size < minBytes) return next();

      const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}-${encoding}"`;
      response.setHeader("Content-Type", contentType);
      response.setHeader("Cache-Control", "public, max-age=3600");
      response.setHeader("Vary", "Accept-Encoding");
      response.setHeader("ETag", etag);
      if (weakEtagMatches(request.headers["if-none-match"], etag)) {
        response.status(304).end();
        return;
      }

      const key = `${filePath}:${stat.size}:${stat.mtimeMs}:${encoding}`;
      let pending = cache.get(key);
      if (!pending) {
        pending = fs
          .readFile(filePath)
          .then((source) => compressBuffer(source, encoding))
          .catch((error) => {
            cache.delete(key);
            throw error;
          });
        // Cache only if compression succeeds; the promise itself is shared
        // by concurrent requests for the same asset.
        cache.set(key, pending, Math.max(stat.size, 1));
        pending.catch(() => {
          cache.delete(key);
        });
      }

      try {
        const compressed = await pending;
        if (response.headersSent || response.writableEnded) return;
        response.setHeader("Content-Encoding", encoding);
        response.setHeader("Content-Length", String(compressed.length));
        response.status(200);
        if (request.method === "HEAD") response.end();
        else response.end(compressed);
      } catch {
        // Compression failure: clear headers we added and let static serve it.
        if (!response.headersSent) {
          response.removeHeader("ETag");
          response.removeHeader("Cache-Control");
          response.removeHeader("Content-Type");
          response.removeHeader("Vary");
          next();
        }
      }
    })().catch(() => next());
  };
}
