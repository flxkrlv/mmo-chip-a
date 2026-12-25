import { readFileSync } from "node:fs";
import { Router } from "express";

/** Backend version, read from backend/package.json in both source and dist. */
function readBackendVersion(): string {
  try {
    const raw = readFileSync(new URL("../../package.json", import.meta.url), "utf8");
    const parsed = JSON.parse(raw) as { version?: unknown };
    return typeof parsed.version === "string" ? parsed.version : "unknown";
  } catch {
    return "unknown";
  }
}

const BACKEND_VERSION = readBackendVersion();

export function createHealthRouter() {
  const router = Router();

  router.get("/api/health", (_request, response) => {
    // Desktop shells pass a per-launch token; the shell only attaches to a
    // backend whose response carries its own token, so a stale or foreign
    // process on the preferred port is never mistaken for our child.
    const instance = process.env.CHIPTOOL_DESKTOP_INSTANCE;
    if (instance) response.setHeader("X-ChipTool-Instance", instance);
    response.json({ ok: true, version: BACKEND_VERSION });
  });

  return router;
}
