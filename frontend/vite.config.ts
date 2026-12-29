import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";
import path from "node:path";

const packageJson = JSON.parse(
  readFileSync(new URL("./package.json", import.meta.url), "utf8"),
) as { version?: string };

export default defineConfig({
  plugins: [react()],
  define: {
    __APP_VERSION__: JSON.stringify(packageJson.version ?? "unknown"),
  },
  // NetlistDraw is consumed as a package but can be rebuilt locally without
  // changing its npm version. Prebundling it in node_modules/.vite would keep
  // serving the previous build until Vite's cache hash changes, so load the
  // built ESM directly and only prebundle its CJS dependency (elkjs).
  optimizeDeps: {
    exclude: ["netlistdraw", "@netlistdraw/react"],
    include: ["elkjs/lib/elk.bundled.js"],
  },
  resolve: {
    alias: {
      comlink: path.resolve(
        __dirname,
        "../node_modules/comlink/dist/esm/comlink.js"
      ),
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          if (
            /node_modules[\\/](react|react-dom|scheduler|react-router|react-router-dom)[\\/]/.test(
              id
            )
          ) {
            return "vendor-react";
          }
          if (/node_modules[\\/]@tanstack[\\/]/.test(id)) {
            return "vendor-tanstack";
          }
          return undefined;
        },
      },
    },
  },
  server: {
    port: 5173,
    host: "0.0.0.0",
    proxy: {
      "/api/ws": {
        target: "ws://localhost:3001",
        ws: true,
        rewriteWsOrigin: true,
      },
      "/api": {
        target: "http://localhost:3001",
        timeout: 600000,
        proxyTimeout: 600000,
      },
      // MCP clients connect to /mcp (see the die viewer's MCP tab).
      "/mcp": "http://localhost:3001",
    },
  },
});
