import { getAuthToken } from "../state/auth";

export class ApiError extends Error {
  status: number;
  body: unknown;
  constructor(status: number, message: string, body: unknown) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

async function parseResponse<T>(response: Response): Promise<T> {
  const text = await response.text();
  const body = text ? safeJson(text) : null;
  if (!response.ok) {
    const message =
      (body && typeof body === "object" && "error" in body && typeof (body as { error: unknown }).error === "string"
        ? (body as { error: string }).error
        : null) ||
      response.statusText ||
      `HTTP ${response.status}`;
    throw new ApiError(response.status, message, body);
  }
  return body as T;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export function authHeaders(): Record<string, string> {
  const token = getAuthToken();
  if (token) {
    return { Authorization: `Bearer ${token}` };
  }
  return {};
}

const CLIENT_ID_KEY = "mca-client-id";
const CLIENT_TAB_KEY = "mca-client-tab";
const TAB_NAME_PREFIX = "mca-tab:";
let memoryClientId: string | null = null;

function randomId(): string {
  const bytes = new Uint8Array(12);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function currentTabToken(): string | null {
  if (typeof window === "undefined") return null;
  try {
    let name = typeof window.name === "string" ? window.name : "";
    if (!name.startsWith(TAB_NAME_PREFIX)) {
      name = `${TAB_NAME_PREFIX}${randomId()}`;
      window.name = name;
    }
    return name;
  } catch {
    return null;
  }
}

/**
 * Stable per-tab client id. Sent with API writes and on the WebSocket URL so
 * the server can skip the echo event for the tab that made the write (it
 * already applied the change optimistically). It is not auth.
 *
 * sessionStorage survives reloads but browsers clone it when duplicating a
 * tab; the window.name token detects the clone and re-keys the new tab while
 * a normal reload keeps both values matching.
 */
export function getClientId(): string {
  try {
    const tab = currentTabToken();
    if (typeof sessionStorage === "undefined") {
      memoryClientId ??= randomId();
      return memoryClientId;
    }
    const existing = sessionStorage.getItem(CLIENT_ID_KEY);
    if (existing && tab && sessionStorage.getItem(CLIENT_TAB_KEY) === tab) {
      return existing;
    }
    const id = randomId();
    sessionStorage.setItem(CLIENT_ID_KEY, id);
    if (tab) sessionStorage.setItem(CLIENT_TAB_KEY, tab);
    return id;
  } catch {
    memoryClientId ??= randomId();
    return memoryClientId;
  }
}

/** Auth and per-tab id headers for one request. */
export function requestHeaders(_path: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { ...authHeaders() };
  if (json) headers["Content-Type"] = "application/json";
  headers["x-client-id"] = getClientId();
  return headers;
}

export async function apiGet<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, { signal, headers: requestHeaders(path) });
  return parseResponse<T>(response);
}

export async function apiPut<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(path, {
    method: "PUT",
    headers: requestHeaders(path, true),
    body: JSON.stringify(body)
  });
  return parseResponse<T>(response);
}

export async function apiPatch<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(path, {
    method: "PATCH",
    headers: requestHeaders(path, true),
    body: JSON.stringify(body)
  });
  return parseResponse<T>(response);
}

export async function apiPost<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, {
    method: "POST",
    signal,
    headers: requestHeaders(path, true),
    body: JSON.stringify(body)
  });
  return parseResponse<T>(response);
}

export async function apiDelete<T>(path: string): Promise<T> {
  const response = await fetch(path, { method: "DELETE", headers: requestHeaders(path) });
  return parseResponse<T>(response);
}

export async function apiUpload<T>(path: string, formData: FormData): Promise<T> {
  // Don't set Content-Type — browser sets multipart/form-data with boundary automatically
  const headers = requestHeaders(path);
  const response = await fetch(path, { method: "POST", body: formData, headers });
  return parseResponse<T>(response);
}
