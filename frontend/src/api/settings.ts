/**
 * settings.ts — tiered settings API client (Gate 5).
 *
 * Thin fetch layer over the backend settings routes. Uses the existing auth
 * and per-tab client-id headers; carries the server revision in If-Match on
 * PUT and If-None-Match on GET. A 409 conflict throws ApiError whose body
 * carries the current server document so callers can adopt it (server wins).
 */

import { ApiError, requestHeaders } from "./client";

export interface SettingsDocument {
  rev: number;
  updatedAt: string | null;
  updatedBy?: string | null;
  settings: Record<string, unknown>;
}

export interface GetSettingsResult {
  notModified: boolean;
  doc: SettingsDocument;
}

async function parseJsonOrThrow(response: Response): Promise<unknown> {
  const text = await response.text();
  const body = text ? (() => {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  })() : null;
  if (!response.ok) {
    const message =
      body && typeof body === "object" && "error" in body && typeof (body as { error: unknown }).error === "string"
        ? (body as { error: string }).error
        : response.statusText || `HTTP ${response.status}`;
    throw new ApiError(response.status, message, body);
  }
  return body;
}

export async function getSettingsDocument(
  path: string,
  etag?: string
): Promise<GetSettingsResult> {
  const headers = requestHeaders(path);
  if (etag) headers["If-None-Match"] = etag;
  const response = await fetch(path, { headers });
  if (response.status === 304) {
    return { notModified: true, doc: { rev: 0, updatedAt: null, settings: {} } };
  }
  const doc = (await parseJsonOrThrow(response)) as SettingsDocument;
  return { notModified: false, doc };
}

export async function putSettingsDocument(
  path: string,
  settings: Record<string, unknown>,
  baseRev?: number | null
): Promise<SettingsDocument> {
  const headers = requestHeaders(path, true);
  if (typeof baseRev === "number" && baseRev >= 0) {
    headers["If-Match"] = `W/"rev-${baseRev}"`;
  }
  const response = await fetch(path, {
    method: "PUT",
    headers,
    body: JSON.stringify({ settings, baseRev: baseRev ?? undefined })
  });
  return (await parseJsonOrThrow(response)) as SettingsDocument;
}

export function settingsEtag(doc: Pick<SettingsDocument, "rev">): string {
  return `W/"rev-${doc.rev}"`;
}

export const globalSettingsPath = "/api/global-settings";
export const userSettingsPath = "/api/user-settings";
export const projectSettingsPath = (dieId: string) =>
  `/api/dies/${encodeURIComponent(dieId)}/project-settings`;
export const userProjectSettingsPath = (dieId: string) =>
  `/api/dies/${encodeURIComponent(dieId)}/user-project-settings`;

export function getGlobalSettings(etag?: string): Promise<GetSettingsResult> {
  return getSettingsDocument(globalSettingsPath, etag);
}

export function putGlobalSettings(
  settings: Record<string, unknown>,
  baseRev?: number | null
): Promise<SettingsDocument> {
  return putSettingsDocument(globalSettingsPath, settings, baseRev);
}

export function getUserSettings(etag?: string): Promise<GetSettingsResult> {
  return getSettingsDocument(userSettingsPath, etag);
}

export function putUserSettings(
  settings: Record<string, unknown>,
  baseRev?: number | null
): Promise<SettingsDocument> {
  return putSettingsDocument(userSettingsPath, settings, baseRev);
}

export function getProjectSettings(dieId: string, etag?: string): Promise<GetSettingsResult> {
  return getSettingsDocument(projectSettingsPath(dieId), etag);
}

export function putProjectSettings(
  dieId: string,
  settings: Record<string, unknown>,
  baseRev?: number | null
): Promise<SettingsDocument> {
  return putSettingsDocument(projectSettingsPath(dieId), settings, baseRev);
}

export function getUserProjectSettings(dieId: string, etag?: string): Promise<GetSettingsResult> {
  return getSettingsDocument(userProjectSettingsPath(dieId), etag);
}

export function putUserProjectSettings(
  dieId: string,
  settings: Record<string, unknown>,
  baseRev?: number | null
): Promise<SettingsDocument> {
  return putSettingsDocument(userProjectSettingsPath(dieId), settings, baseRev);
}
