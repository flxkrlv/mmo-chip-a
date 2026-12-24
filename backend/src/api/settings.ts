/**
 * settings.ts — tiered settings persistence (Gate 5).
 *
 *   Global       GET/PUT /api/global-settings
 *                <dataRoot>/global-settings.json, shared by all users/projects.
 *   Project      GET/PUT /api/dies/:dieId/project-settings
 *                <projectDir>/settings.json (managed or folder project).
 *   User         GET/PUT /api/user-settings
 *                <dataRoot>/user-settings/<userId>.json.
 *   User×Project GET/PUT /api/dies/:dieId/user-project-settings
 *                <dataRoot>/user-project-settings/<userId>/<dieId>.json —
 *                deliberately outside the project folder so personal state
 *                never travels inside a project ZIP.
 *
 * Every document is `{ rev, updatedAt, updatedBy, settings }`. Responses carry
 * a weak ETag `W/"rev-N"`; GET honours If-None-Match (304); PUT honours
 * If-Match / `baseRev` and answers 409 with the current document on a stale
 * write. Secrets (`llmProvider.apiKey`) are stripped before anything is
 * stored, so a settings document can never leak an API key.
 *
 * Auth: existing JWT middleware identity; dev mode falls back to `dev`.
 * There is no role model yet (Gate 9 RBAC), so any authenticated user may
 * write Global settings. The frontend SettingsPanel is the single editor.
 */

import { promises as fs } from "node:fs";
import path from "node:path";
import { Router, type Request } from "express";
import type { AuthPayload } from "../types.js";
import { extractAuthFromRequest, isAuthEnabled } from "../auth/middleware.js";
import { resolveProjectDir } from "../projectLayout.js";
import { readDieRecord, writeJsonAtomic } from "../store.js";
import {
  GLOBAL_SETTING_KEYS,
  PROJECT_SETTING_KEYS,
  USER_SETTING_KEYS,
  USER_PROJECT_SETTING_KEYS,
  SECRET_SETTING_PATHS,
  type SettingsTier
} from "shared/settings";

export const MAX_GLOBAL_SETTINGS_BYTES = 256 * 1024;
export const MAX_PROJECT_SETTINGS_BYTES = 128 * 1024;
export const MAX_USER_SETTINGS_BYTES = 1024 * 1024;
export const MAX_USER_PROJECT_SETTINGS_BYTES = 256 * 1024;

const SAFE_SEGMENT = /^[A-Za-z0-9_-]{1,64}$/;

export interface SettingsDocument {
  rev: number;
  updatedAt: string | null;
  updatedBy?: string | null;
  settings: Record<string, unknown>;
}

type ChangeNotify = (rev: number, originClientId: string | null) => void;

export interface SettingsRouterConfig {
  dataRoot: string;
  onGlobalSettingsChanged?: ChangeNotify;
  onProjectSettingsChanged?: (dieId: string, rev: number, originClientId: string | null) => void;
  onUserSettingsChanged?: (userId: string, rev: number, originClientId: string | null) => void;
  onUserProjectSettingsChanged?: (
    userId: string,
    dieId: string,
    rev: number,
    originClientId: string | null
  ) => void;
}

export function settingsEtag(rev: number): string {
  return `W/"rev-${rev}"`;
}

/** Weak comparison per RFC 9110 for If-None-Match / ETag. */
export function ifNoneMatchMatches(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  const strip = (value: string) => value.trim().replace(/^W\//, "");
  const target = strip(etag);
  return header
    .split(",")
    .map((part) => part.trim())
    .some((part) => part === "*" || strip(part) === target);
}

/** Parse `W/"rev-N"` (or plain `"rev-N"`) into N; null when unparseable. */
export function parseSettingsEtag(header: string | undefined): number | null {
  if (!header) return null;
  const match = /rev-(\d+)/.exec(header.trim());
  if (!match) return null;
  const rev = Number.parseInt(match[1], 10);
  return Number.isFinite(rev) ? rev : null;
}

function actorOf(request: Request): AuthPayload | null {
  if (!isAuthEnabled()) return { userId: "dev", username: "dev" };
  return extractAuthFromRequest(request);
}

function originClientId(request: Request): string | null {
  const raw = request.headers["x-client-id"];
  return typeof raw === "string" && raw.length > 0 && raw.length <= 128 ? raw : null;
}

function safeSegment(value: string): string {
  return SAFE_SEGMENT.test(value) ? value : Buffer.from(value, "utf8").toString("hex");
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function stripSecrets(settings: Record<string, unknown>): Record<string, unknown> {
  const copy = JSON.parse(JSON.stringify(settings)) as Record<string, unknown>;
  for (const secretPath of SECRET_SETTING_PATHS) {
    const parts = secretPath.split(".");
    let cursor: Record<string, unknown> = copy;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const next = cursor[parts[i]];
      if (!isPlainObject(next)) {
        cursor = {};
        break;
      }
      cursor = next;
    }
    delete cursor[parts[parts.length - 1]];
  }
  return copy;
}

function normalizeTierPayload(
  tier: SettingsTier,
  allowedKeys: readonly string[],
  body: unknown
): { ok: true; settings: Record<string, unknown> } | { ok: false; error: string } {
  const payload = body as { settings?: unknown } | null;
  const settings = payload?.settings;
  if (!isPlainObject(settings)) return { ok: false, error: "settings object required" };
  const allowed = new Set(allowedKeys);
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(settings)) {
    if (!allowed.has(key)) {
      return { ok: false, error: `key "${key}" is not a ${tier} setting` };
    }
    if (value === undefined) continue;
    clean[key] = value;
  }
  return { ok: true, settings: clean };
}

function serializeSize(settings: Record<string, unknown>): number {
  return JSON.stringify(settings).length;
}

async function readDocument(filePath: string): Promise<SettingsDocument> {
  try {
    const raw = await fs.readFile(filePath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (
      isPlainObject(parsed) &&
      typeof parsed.rev === "number" &&
      isPlainObject(parsed.settings)
    ) {
      return {
        rev: parsed.rev,
        updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : null,
        updatedBy: typeof parsed.updatedBy === "string" ? parsed.updatedBy : null,
        settings: parsed.settings
      };
    }
    // Legacy raw settings object written before revisions existed.
    if (isPlainObject(parsed)) {
      return { rev: 0, updatedAt: null, updatedBy: null, settings: parsed };
    }
    return { rev: 0, updatedAt: null, updatedBy: null, settings: {} };
  } catch {
    return { rev: 0, updatedAt: null, updatedBy: null, settings: {} };
  }
}

async function writeDocument(
  filePath: string,
  current: SettingsDocument,
  settings: Record<string, unknown>,
  actor: AuthPayload
): Promise<SettingsDocument> {
  const next: SettingsDocument = {
    rev: current.rev + 1,
    updatedAt: new Date().toISOString(),
    updatedBy: actor.userId,
    settings
  };
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await writeJsonAtomic(filePath, next);
  return next;
}

function baseRevOf(request: Request): number | null {
  const ifMatch = request.headers["if-match"];
  if (typeof ifMatch === "string" && ifMatch.length > 0) {
    const parsed = parseSettingsEtag(ifMatch);
    if (parsed !== null) return parsed;
  }
  const raw = (request.body as { baseRev?: unknown } | null)?.baseRev;
  if (typeof raw === "number" && Number.isInteger(raw) && raw >= 0) return raw;
  return null;
}

function sendDocument(
  request: Request,
  response: import("express").Response,
  doc: SettingsDocument
): void {
  const etag = settingsEtag(doc.rev);
  response.setHeader("ETag", etag);
  response.setHeader("Cache-Control", "no-cache");
  if (request.method === "GET" && ifNoneMatchMatches(request.headers["if-none-match"], etag)) {
    response.status(304).end();
    return;
  }
  response.json(doc);
}

export function createSettingsRouter(config: SettingsRouterConfig) {
  const router = Router();

  function globalFile(): string {
    return path.join(config.dataRoot, "global-settings.json");
  }

  function userFile(userId: string): string {
    return path.join(config.dataRoot, "user-settings", `${safeSegment(userId)}.json`);
  }

  function userProjectFile(userId: string, dieId: string): string {
    return path.join(
      config.dataRoot,
      "user-project-settings",
      safeSegment(userId),
      `${safeSegment(dieId)}.json`
    );
  }

  async function dieExists(dieId: string): Promise<boolean> {
    try {
      await readDieRecord(config.dataRoot, dieId);
      return true;
    } catch {
      return false;
    }
  }

  async function projectFile(dieId: string): Promise<string | null> {
    if (!(await dieExists(dieId))) return null;
    const resolved = await resolveProjectDir(config.dataRoot, dieId);
    if (!resolved.available) return null;
    return path.join(resolved.dir, "settings.json");
  }

  // ── Global ────────────────────────────────────────────────────────

  router.get("/api/global-settings", async (request, response, next) => {
    try {
      if (!actorOf(request)) {
        response.status(401).json({ error: "Authentication required" });
        return;
      }
      const doc = await readDocument(globalFile());
      doc.settings = stripSecrets(doc.settings);
      sendDocument(request, response, doc);
    } catch (error) {
      next(error);
    }
  });

  router.put("/api/global-settings", async (request, response, next) => {
    try {
      const actor = actorOf(request);
      if (!actor) {
        response.status(401).json({ error: "Authentication required" });
        return;
      }
      const normalized = normalizeTierPayload("global", GLOBAL_SETTING_KEYS, request.body);
      if (!normalized.ok) {
        response.status(400).json({ error: normalized.error });
        return;
      }
      const settings = stripSecrets(normalized.settings);
      if (serializeSize(settings) > MAX_GLOBAL_SETTINGS_BYTES) {
        response.status(413).json({ error: "settings are too large" });
        return;
      }
      const file = globalFile();
      const current = await readDocument(file);
      const baseRev = baseRevOf(request);
      if (baseRev !== null && baseRev !== current.rev) {
        response.status(409).json({ error: "Settings revision conflict", current });
        return;
      }
      const next = await writeDocument(file, current, settings, actor);
      config.onGlobalSettingsChanged?.(next.rev, originClientId(request));
      sendDocument(request, response, next);
    } catch (error) {
      next(error);
    }
  });

  // ── User ──────────────────────────────────────────────────────────

  router.get("/api/user-settings", async (request, response, next) => {
    try {
      const actor = actorOf(request);
      if (!actor) {
        response.status(401).json({ error: "Authentication required" });
        return;
      }
      const doc = await readDocument(userFile(actor.userId));
      sendDocument(request, response, doc);
    } catch (error) {
      next(error);
    }
  });

  router.put("/api/user-settings", async (request, response, next) => {
    try {
      const actor = actorOf(request);
      if (!actor) {
        response.status(401).json({ error: "Authentication required" });
        return;
      }
      const normalized = normalizeTierPayload("user", USER_SETTING_KEYS, request.body);
      if (!normalized.ok) {
        response.status(400).json({ error: normalized.error });
        return;
      }
      if (serializeSize(normalized.settings) > MAX_USER_SETTINGS_BYTES) {
        response.status(413).json({ error: "settings are too large" });
        return;
      }
      const file = userFile(actor.userId);
      const current = await readDocument(file);
      const baseRev = baseRevOf(request);
      if (baseRev !== null && baseRev !== current.rev) {
        response.status(409).json({ error: "Settings revision conflict", current });
        return;
      }
      const next = await writeDocument(file, current, normalized.settings, actor);
      config.onUserSettingsChanged?.(actor.userId, next.rev, originClientId(request));
      sendDocument(request, response, next);
    } catch (error) {
      next(error);
    }
  });

  // ── Project ───────────────────────────────────────────────────────

  router.get("/api/dies/:dieId/project-settings", async (request, response, next) => {
    try {
      if (!actorOf(request)) {
        response.status(401).json({ error: "Authentication required" });
        return;
      }
      const file = await projectFile(request.params.dieId);
      if (!file) {
        response.status(404).json({ error: "Project folder is not available" });
        return;
      }
      const doc = await readDocument(file);
      sendDocument(request, response, doc);
    } catch (error) {
      next(error);
    }
  });

  router.put("/api/dies/:dieId/project-settings", async (request, response, next) => {
    try {
      const actor = actorOf(request);
      if (!actor) {
        response.status(401).json({ error: "Authentication required" });
        return;
      }
      const normalized = normalizeTierPayload("project", PROJECT_SETTING_KEYS, request.body);
      if (!normalized.ok) {
        response.status(400).json({ error: normalized.error });
        return;
      }
      if (serializeSize(normalized.settings) > MAX_PROJECT_SETTINGS_BYTES) {
        response.status(413).json({ error: "settings are too large" });
        return;
      }
      const file = await projectFile(request.params.dieId);
      if (!file) {
        response.status(404).json({ error: "Project folder is not available" });
        return;
      }
      const current = await readDocument(file);
      const baseRev = baseRevOf(request);
      if (baseRev !== null && baseRev !== current.rev) {
        response.status(409).json({ error: "Settings revision conflict", current });
        return;
      }
      const next = await writeDocument(file, current, normalized.settings, actor);
      config.onProjectSettingsChanged?.(request.params.dieId, next.rev, originClientId(request));
      sendDocument(request, response, next);
    } catch (error) {
      next(error);
    }
  });

  // ── User × Project ────────────────────────────────────────────────

  router.get("/api/dies/:dieId/user-project-settings", async (request, response, next) => {
    try {
      const actor = actorOf(request);
      if (!actor) {
        response.status(401).json({ error: "Authentication required" });
        return;
      }
      if (!(await dieExists(request.params.dieId))) {
        response.status(404).json({ error: "Project not found" });
        return;
      }
      const doc = await readDocument(userProjectFile(actor.userId, request.params.dieId));
      sendDocument(request, response, doc);
    } catch (error) {
      next(error);
    }
  });

  router.put("/api/dies/:dieId/user-project-settings", async (request, response, next) => {
    try {
      const actor = actorOf(request);
      if (!actor) {
        response.status(401).json({ error: "Authentication required" });
        return;
      }
      const normalized = normalizeTierPayload(
        "userProject",
        USER_PROJECT_SETTING_KEYS,
        request.body
      );
      if (!normalized.ok) {
        response.status(400).json({ error: normalized.error });
        return;
      }
      if (serializeSize(normalized.settings) > MAX_USER_PROJECT_SETTINGS_BYTES) {
        response.status(413).json({ error: "settings are too large" });
        return;
      }
      if (!(await dieExists(request.params.dieId))) {
        response.status(404).json({ error: "Project not found" });
        return;
      }
      const file = userProjectFile(actor.userId, request.params.dieId);
      const current = await readDocument(file);
      const baseRev = baseRevOf(request);
      if (baseRev !== null && baseRev !== current.rev) {
        response.status(409).json({ error: "Settings revision conflict", current });
        return;
      }
      const next = await writeDocument(file, current, normalized.settings, actor);
      config.onUserProjectSettingsChanged?.(
        actor.userId,
        request.params.dieId,
        next.rev,
        originClientId(request)
      );
      sendDocument(request, response, next);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
