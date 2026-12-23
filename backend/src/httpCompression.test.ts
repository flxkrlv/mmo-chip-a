import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { createServer, request as httpRequest, type Server } from "node:http";
import os from "node:os";
import path from "node:path";
import test, { afterEach } from "node:test";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import express from "express";
import {
  createJsonCompressionMiddleware,
  createStaticCompressionMiddleware,
  selectEncoding
} from "./httpCompression.js";

const servers: Server[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections?.();
          server.close(() => resolve());
        })
    )
  );
  await Promise.all(
    tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true }))
  );
});

interface RawResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

function rawGet(
  port: number,
  urlPath: string,
  headers: Record<string, string> = {},
  method = "GET"
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: "127.0.0.1", port, path: urlPath, method, headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks)
          })
        );
      }
    );
    req.on("error", reject);
    req.end();
  });
}

async function listen(app: express.Express): Promise<number> {
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  servers.push(server);
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return address.port;
}

test("selectEncoding honours q-values, wildcard and explicit q=0", () => {
  assert.equal(selectEncoding(undefined), null);
  assert.equal(selectEncoding(""), null);
  assert.equal(selectEncoding("gzip"), "gzip");
  assert.equal(selectEncoding("br, gzip"), "br");
  assert.equal(selectEncoding("gzip;q=0.9, br;q=0.4"), "gzip");
  assert.equal(selectEncoding("br;q=0.4, gzip;q=0.9"), "gzip");
  assert.equal(selectEncoding("br;q=0, gzip;q=1"), "gzip");
  assert.equal(selectEncoding("br;q=0, *;q=0.5"), "gzip");
  assert.equal(selectEncoding("*"), "br");
  assert.equal(selectEncoding("br;q=0, gzip;q=0"), null);
  assert.equal(selectEncoding("deflate, zstd"), null);
  assert.equal(selectEncoding("x-gzip;q=1, br;q=0.2"), "gzip");
});

test("JSON middleware compresses large responses async with br and gzip", async () => {
  const app = express();
  app.use(createJsonCompressionMiddleware());
  app.get("/big", (_request, response) => {
    response.json({ items: Array.from({ length: 200 }, (_, i) => ({ i, text: "chip" })) });
  });
  app.get("/small", (_request, response) => {
    response.json({ ok: true });
  });
  app.get("/pre-encoded", (_request, response) => {
    response.setHeader("Content-Encoding", "br");
    response.setHeader("Content-Type", "application/json");
    response.end(Buffer.from("already-compressed"));
  });
  app.get("/circular", (_request, response) => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    response.json(circular);
  });
  app.use(
    (
      error: unknown,
      _request: express.Request,
      response: express.Response,
      _next: express.NextFunction
    ) => {
      response.status(500).json({ error: error instanceof Error ? error.message : "error" });
    }
  );
  const port = await listen(app);

  const br = await rawGet(port, "/big", { "Accept-Encoding": "br, gzip" });
  assert.equal(br.status, 200);
  assert.equal(br.headers["content-encoding"], "br");
  assert.match(String(br.headers["vary"]), /Accept-Encoding/i);
  assert.equal(Number(br.headers["content-length"]), br.body.length);
  assert.ok(br.body.length < 2048);
  const brJson = JSON.parse(brotliDecompressSync(br.body).toString("utf8"));
  assert.equal(brJson.items.length, 200);
  assert.match(String(br.headers["content-type"]), /application\/json/);

  const gz = await rawGet(port, "/big", { "Accept-Encoding": "gzip;q=0.9, br;q=0.2" });
  assert.equal(gz.headers["content-encoding"], "gzip");
  assert.equal(Number(gz.headers["content-length"]), gz.body.length);
  assert.equal(JSON.parse(gunzipSync(gz.body).toString("utf8")).items.length, 200);

  const qZero = await rawGet(port, "/big", { "Accept-Encoding": "br;q=0, gzip;q=0" });
  assert.equal(qZero.status, 200);
  assert.equal(qZero.headers["content-encoding"], undefined);
  assert.equal(JSON.parse(qZero.body.toString("utf8")).items.length, 200);

  const small = await rawGet(port, "/small", { "Accept-Encoding": "gzip" });
  assert.equal(small.headers["content-encoding"], undefined);
  assert.deepEqual(JSON.parse(small.body.toString("utf8")), { ok: true });

  const head = await rawGet(port, "/big", { "Accept-Encoding": "gzip" }, "HEAD");
  assert.equal(head.status, 200);
  assert.equal(head.headers["content-encoding"], "gzip");
  assert.ok(Number(head.headers["content-length"]) > 0);
  assert.equal(head.body.length, 0);

  const preEncoded = await rawGet(port, "/pre-encoded", { "Accept-Encoding": "gzip" });
  assert.equal(preEncoded.headers["content-encoding"], "br");
  assert.equal(preEncoded.body.toString("utf8"), "already-compressed");

  const circular = await rawGet(port, "/circular", { "Accept-Encoding": "gzip" });
  assert.equal(circular.status, 500);
  assert.match(circular.body.toString("utf8"), /circular/i);
});

test("static middleware compresses text assets, caches by path/mtime/size/encoding, and supports 304", async () => {
  const dist = await fs.mkdtemp(path.join(os.tmpdir(), "chip-static-compress-"));
  tempDirs.push(dist);
  const html = `<!doctype html><html><body>${"<div>chip</div>".repeat(200)}</body></html>`;
  const js = `export const chip = ${JSON.stringify("wire ".repeat(1000))};`;
  const css = `.chip { color: #123456; }\n`.repeat(200);
  const tiny = "ok";
  await fs.writeFile(path.join(dist, "index.html"), html);
  await fs.writeFile(path.join(dist, "app.js"), js);
  await fs.writeFile(path.join(dist, "style.css"), css);
  await fs.writeFile(path.join(dist, "tiny.txt"), tiny);
  await fs.writeFile(path.join(dist, "image.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]));

  const app = express();
  app.use(createStaticCompressionMiddleware(dist, { staticCacheMaxEntries: 2 }));
  app.use(express.static(dist, { index: false, maxAge: "1h" }));
  const port = await listen(app);

  const jsBr = await rawGet(port, "/app.js", { "Accept-Encoding": "br, gzip" });
  assert.equal(jsBr.status, 200);
  assert.equal(jsBr.headers["content-encoding"], "br");
  assert.match(String(jsBr.headers["content-type"]), /javascript/);
  assert.equal(jsBr.headers["cache-control"], "public, max-age=3600");
  assert.match(String(jsBr.headers["vary"]), /Accept-Encoding/i);
  assert.equal(Number(jsBr.headers["content-length"]), jsBr.body.length);
  assert.equal(brotliDecompressSync(jsBr.body).toString("utf8"), js);

  const etag = String(jsBr.headers["etag"]);
  const notModified = await rawGet(port, "/app.js", {
    "Accept-Encoding": "br, gzip",
    "If-None-Match": etag
  });
  assert.equal(notModified.status, 304);
  assert.equal(notModified.body.length, 0);

  const jsGzip = await rawGet(port, "/app.js", { "Accept-Encoding": "gzip" });
  assert.equal(jsGzip.headers["content-encoding"], "gzip");
  assert.notEqual(jsGzip.headers["etag"], etag);
  assert.equal(gunzipSync(jsGzip.body).toString("utf8"), js);

  const htmlBr = await rawGet(port, "/index.html", { "Accept-Encoding": "gzip, br" });
  assert.equal(htmlBr.headers["content-encoding"], "br");
  assert.match(String(htmlBr.headers["content-type"]), /text\/html/);
  assert.equal(brotliDecompressSync(htmlBr.body).toString("utf8"), html);

  const cssGz = await rawGet(port, "/style.css", { "Accept-Encoding": "gzip" });
  assert.equal(cssGz.headers["content-encoding"], "gzip");
  assert.equal(gunzipSync(cssGz.body).toString("utf8"), css);

  const identity = await rawGet(port, "/app.js");
  assert.equal(identity.status, 200);
  assert.equal(identity.headers["content-encoding"], undefined);
  assert.equal(identity.body.toString("utf8"), js);

  const tinyResponse = await rawGet(port, "/tiny.txt", { "Accept-Encoding": "gzip" });
  assert.equal(tinyResponse.status, 200);
  assert.equal(tinyResponse.headers["content-encoding"], undefined);
  assert.equal(tinyResponse.body.toString("utf8"), tiny);

  const png = await rawGet(port, "/image.png", { "Accept-Encoding": "gzip" });
  assert.equal(png.status, 200);
  assert.equal(png.headers["content-encoding"], undefined);

  const traversal = await rawGet(port, "/%2e%2e/package.json", { "Accept-Encoding": "gzip" });
  assert.equal(traversal.status, 404);
});
