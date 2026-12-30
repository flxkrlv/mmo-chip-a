#!/usr/bin/env node
/**
 * Loopback-only static server for the generated placement v3 gallery.
 *
 *   node benchmarks/placement-v3-static/serve.mjs [--port=4186]
 *   node benchmarks/placement-v3-static/serve.mjs --stop
 *
 * Binds 127.0.0.1 only (never 0.0.0.0). The PID/port is written to
 * qa-output/serve.pid.json; `--stop` kills only that recorded process and
 * removes the records. The primary review path remains opening
 * dist/index.html directly from disk (file://).
 */
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.join(here, "dist");
const stateDir = path.join(here, "qa-output");
const statePath = path.join(stateDir, "serve.pid.json");
const args = process.argv.slice(2);
const stop = args.includes("--stop");
const portArg = args.find((a) => a.startsWith("--port="));
const port = Number(portArg ? portArg.slice("--port=".length) : process.env.V3_GALLERY_PORT ?? 4186);

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function stopServer() {
  if (!existsSync(statePath)) {
    console.log("[v3-serve] no running server recorded (qa-output/serve.pid.json missing); nothing to stop.");
    return;
  }
  let state;
  try {
    state = JSON.parse(readFileSync(statePath, "utf8"));
  } catch {
    rmSync(statePath, { force: true });
    console.error("[v3-serve] server state file was unreadable; removed it. Stop any process you started manually.");
    process.exitCode = 1;
    return;
  }
  const pid = Number(state.pid);
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) {
    rmSync(statePath, { force: true });
    console.error("[v3-serve] invalid PID in state file; removed it.");
    process.exitCode = 1;
    return;
  }
  if (!pidAlive(pid)) {
    rmSync(statePath, { force: true });
    console.log(`[v3-serve] recorded server pid ${pid} is not running; removed stale state file.`);
    return;
  }
  try {
    process.kill(pid, "SIGTERM");
  } catch (error) {
    console.error(`[v3-serve] could not stop pid ${pid}: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
    return;
  }
  rmSync(statePath, { force: true });
  console.log(`[v3-serve] stopped loopback server pid ${pid} (port ${state.port ?? "?"}).`);
}

if (stop) {
  stopServer();
  process.exit();
}

if (!existsSync(path.join(distDir, "index.html"))) {
  console.error(`[v3-serve] ERROR: gallery is not generated (${path.join(distDir, "index.html")} missing).`);
  console.error("[v3-serve] FIX:   run `npm run benchmark:v3:generate` (or `npm run benchmark:v3:build`).");
  process.exit(2);
}
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error(`[v3-serve] ERROR: invalid port ${portArg ?? process.env.V3_GALLERY_PORT}. Use --port=1..65535.`);
  process.exit(2);
}
if (existsSync(statePath)) {
  try {
    const prev = JSON.parse(readFileSync(statePath, "utf8"));
    if (Number.isInteger(prev.pid) && prev.pid !== process.pid && pidAlive(prev.pid)) {
      console.error(`[v3-serve] ERROR: another server is already recorded (pid ${prev.pid}, port ${prev.port}).`);
      console.error("[v3-serve] FIX:   run `npm run benchmark:v3:stop` first.");
      process.exit(2);
    }
  } catch {
    /* stale unreadable state is overwritten below */
  }
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".sp": "text/plain; charset=utf-8",
  ".cir": "text/plain; charset=utf-8",
  ".spectre": "text/plain; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".png": "image/png",
};

const server = createServer((req, res) => {
  try {
    const rawPath = decodeURIComponent((req.url ?? "/").split("?")[0]);
    const rel = rawPath === "/" || rawPath === "" ? "index.html" : rawPath.replace(/^\/+/, "");
    const file = path.resolve(distDir, rel);
    if (file !== distDir && !file.startsWith(distDir + path.sep)) {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Forbidden");
      return;
    }
    const target = existsSync(file) && path.extname(file) === "" && existsSync(path.join(file, "index.html"))
      ? path.join(file, "index.html")
      : file;
    if (!existsSync(target) || !path.extname(target)) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found");
      return;
    }
    const data = readFileSync(target);
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(target).toLowerCase()] ?? "application/octet-stream",
      "Content-Length": data.length,
      "Cache-Control": "no-store",
    });
    res.end(data);
  } catch (error) {
    res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
    res.end(error instanceof Error ? error.message : String(error));
  }
});

server.on("error", (error) => {
  console.error(`[v3-serve] ERROR: ${error.message}`);
  if (error.code === "EADDRINUSE") {
    console.error(`[v3-serve] port ${port} is in use. Try --port=4187 or stop the other process.`);
  }
  process.exit(2);
});

server.listen(port, "127.0.0.1", () => {
  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : port;
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(statePath, JSON.stringify({ pid: process.pid, port: actualPort, url: `http://127.0.0.1:${actualPort}/` }, null, 2) + "\n");
  console.log(`[v3-serve] gallery: http://127.0.0.1:${actualPort}/`);
  console.log(`[v3-serve] loopback only (127.0.0.1), pid ${process.pid}`);
  console.log("[v3-serve] stop with: npm run benchmark:v3:stop");
  console.log("[v3-serve] (or open dist/index.html directly from disk; file:// works without a server)");
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    server.close(() => {
      if (existsSync(statePath)) rmSync(statePath, { force: true });
      process.exit(0);
    });
  });
}
