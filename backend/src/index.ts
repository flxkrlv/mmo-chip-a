// Bump libuv thread pool before any module imports sharp/fs. Static ESM imports
// run before module-level code, so we use dynamic imports below to ensure this
// env var is in place before sharp's native binding initializes.
if (!process.env.UV_THREADPOOL_SIZE) {
  process.env.UV_THREADPOOL_SIZE = "16";
}

async function main() {
  const os = await import("node:os");
  const sharp = (await import("sharp")).default;
  // Cache decoded image data between tile generation calls for the same file,
  // but never cache open input files: the file cache keeps a source handle
  // alive after the pipeline finishes, and a pyramidal TIFF read through a
  // stored level then stays locked on Windows (EBUSY on delete/rename) until
  // the process exits.
  sharp.cache({ memory: 256, files: 0, items: 200 });
  // Use half of available cores — leave the rest for Express, die tiles, ML.
  sharp.concurrency(Math.max(1, Math.floor((os.availableParallelism?.() ?? 4) / 2)));

  const { createApp } = await import("./app.js");
  const { config } = await import("./config.js");
  const { ensureDataStore } = await import("./store.js");
  const { attachWebSocketBroadcaster } = await import("./ws.js");
  const { verifyToken, isAuthEnabled } = await import("./auth/middleware.js");
  const { createServer } = await import("node:http");

  await ensureDataStore(config.dataRoot);
  const httpServer = createServer();
  httpServer.requestTimeout = 0;
  httpServer.headersTimeout = 0;
  httpServer.timeout = 0;
  const authEnabled = isAuthEnabled();
  const broadcaster = attachWebSocketBroadcaster(httpServer, verifyToken, authEnabled, {
    dataRoot: config.dataRoot
  });
  const app = createApp({ ...config, broadcaster });
  httpServer.on("request", app);
  httpServer.listen(config.port, () => {
    console.log(`chiptool backend listening on http://localhost:${config.port}`);
  });
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
