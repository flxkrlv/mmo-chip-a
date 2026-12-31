/**
 * spiceHandoff.ts — a tiny server-side mailbox for an agent's finished SPICE
 * run. The SPICE page polls `/latest` and offers to open the run; the file
 * lives inside the project so a restart does not lose it.
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { Router } from "express";
import { resolveProjectDir } from "../projectLayout.js";

const MAX_NETLIST_CHARS = 2_000_000;

function handoffPath(projectDir: string): string {
  return path.join(projectDir, "spice-runs", "latest.json");
}

export function createSpiceHandoffRouter(config: { dataRoot: string }) {
  const router = Router();

  router.post("/api/dies/:dieId/spice-handoff", async (request, response, next) => {
    try {
      const dieId = String(request.params.dieId);
      const body = (request.body ?? {}) as Record<string, unknown>;
      if (typeof body.netlist !== "string" || body.netlist.length === 0) {
        response.status(400).json({ error: "netlist is required" });
        return;
      }
      if (body.netlist.length > MAX_NETLIST_CHARS) {
        response.status(413).json({ error: "netlist is too large for a handoff" });
        return;
      }
      if (body.view !== undefined && !["waveforms", "testbench", "schematic", "netlist"].includes(String(body.view))) {
        response.status(400).json({ error: "view must be waveforms, testbench, schematic, or netlist" });
        return;
      }
      for (const field of ["autoOpen", "autoRunOp"] as const) {
        if (body[field] !== undefined && typeof body[field] !== "boolean") {
          response.status(400).json({ error: `${field} must be a boolean` });
          return;
        }
      }
      if (body.dcSetup !== undefined) {
        const setup = body.dcSetup as Record<string, unknown>;
        const validKind = (kind: unknown) =>
          kind === "reference" || kind === "dc_voltage" || kind === "dc_current" || kind === "high_z" || kind === "external";
        const excitations = setup && typeof setup === "object" ? setup.excitations : undefined;
        if (
          !setup || typeof setup !== "object" ||
          (setup.mode !== "dcSetup" && setup.mode !== "customTestbench") ||
          !Array.isArray(excitations) ||
          excitations.some((entry) => {
            if (!entry || typeof entry !== "object") return true;
            const e = entry as Record<string, unknown>;
            return typeof e.terminal !== "string" || e.terminal.length === 0 || !validKind(e.kind) ||
              (e.value !== undefined && (typeof e.value !== "number" || !Number.isFinite(e.value)));
          })
        ) {
          response.status(400).json({ error: "dcSetup is invalid" });
          return;
        }
      }
      const { dir } = await resolveProjectDir(config.dataRoot, dieId);
      const target = handoffPath(dir);
      await fs.mkdir(path.dirname(target), { recursive: true });
      const at = typeof body.at === "number" && Number.isFinite(body.at) ? body.at : Date.now();
      const record = { ...body, dieId, at };
      await fs.writeFile(target, JSON.stringify(record, null, 2), "utf8");
      response.json({ ok: true, at });
    } catch (error) {
      next(error);
    }
  });

  router.get("/api/dies/:dieId/spice-handoff/latest", async (request, response, next) => {
    try {
      const dieId = String(request.params.dieId);
      const { dir } = await resolveProjectDir(config.dataRoot, dieId);
      try {
        const raw = await fs.readFile(handoffPath(dir), "utf8");
        const record = JSON.parse(raw) as Record<string, unknown>;
        response.json({ ...record, dieId });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          response.status(404).json({ error: "no SPICE handoff yet" });
          return;
        }
        throw error;
      }
    } catch (error) {
      next(error);
    }
  });

  return router;
}
