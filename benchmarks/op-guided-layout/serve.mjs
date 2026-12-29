/**
 * Tiny local static server for the self-contained benchmark gallery.
 *
 * Usage: node benchmarks/op-guided-layout/serve.mjs [port]
 * Default: http://localhost:4175/
 */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "gallery");
const port = Number(process.argv[2] ?? process.env.PORT ?? 4175);

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", `http://localhost:${port}`);
    let relative = decodeURIComponent(url.pathname);
    if (relative === "/") relative = "/index.html";
    const file = path.resolve(root, `.${relative}`);
    if (!file.startsWith(root)) {
      res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
      res.end("Forbidden");
      return;
    }
    if (relative === "/results.json") {
      const data = await readFile(path.join(here, "results.json"));
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(data);
      return;
    }
    const data = await readFile(file);
    const ext = path.extname(file).toLowerCase();
    const type = ext === ".html" ? "text/html; charset=utf-8"
      : ext === ".json" ? "application/json; charset=utf-8"
      : ext === ".svg" ? "image/svg+xml; charset=utf-8"
      : ext === ".css" ? "text/css; charset=utf-8"
      : "application/octet-stream";
    res.writeHead(200, { "content-type": type, "cache-control": "no-store" });
    res.end(data);
  } catch (error) {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end(`Not found: ${error instanceof Error ? error.message : String(error)}`);
  }
});

server.listen(port, "127.0.0.1", () => {
  console.log(`OP-guided layout gallery: http://localhost:${port}/`);
});
