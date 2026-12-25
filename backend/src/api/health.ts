import { Router } from "express";

export function createHealthRouter() {
  const router = Router();

  router.get("/api/health", (_request, response) => {
    // Desktop shells pass a per-launch token; the shell only attaches to a
    // backend whose response carries its own token, so a stale or foreign
    // process on the preferred port is never mistaken for our child.
    const instance = process.env.CHIPTOOL_DESKTOP_INSTANCE;
    if (instance) response.setHeader("X-ChipTool-Instance", instance);
    response.json({ ok: true });
  });

  return router;
}
