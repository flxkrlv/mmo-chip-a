/**
 * Tiny local loopback static server for the self-contained Gate 7 gallery.
 *
 * Usage: node benchmarks/supply-layout-v2/serve.mjs [port]
 * Default: http://127.0.0.1:4185/
 *
 * Serves only files below benchmarks/supply-layout-v2/gallery plus results.json
 * from the benchmark directory. No network, no uploads, no external assets.
 */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "gallery");
const port = Number(process.argv[2] ?? process.env.PORT ?? 4185);

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
    let relative = decodeURIComponent(url.pathname);
    if (relative === "/") relative = "/index.html";
    const file = path.resolve(root, `.${relative}`);
    if (!file.startsWith(root) && file !== root) {
      res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
      res.end("Forbidden");
      return;
    }
    if (relative === "/results.json" || relative === "/summary.json") {
      const data = await readFile(path.join(here, path.basename(relative)));
      res.writeHead(200, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      });
      res.end(data);
      return;
    }
    const data = await readFile(file);
    const ext = path.extname(file).toLowerCase();
    const type = ext === ".html"
      ? "text/html; charset=utf-8"
      : ext === ".json"
        ? "application/json; charset=utf-8"
        : ext === ".svg"
          ? "image/svg+xml; charset=utf-8"
          : ext === ".css"
            ? "text/css; charset=utf-8"
            : "application/octet-stream";
    res.writeHead(200, { "content-type": type, "cache-control": "no-store" });
    res.end(data);
  } catch (error) {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end(`Not found: ${error instanceof Error ? error.message : String(error)}`);
  }
});

server.listen(port, "127.0.0.1", () => {
  console.log(`Supply-oriented layout v2 gallery: http://127.0.0.1:${port}/`);
});
