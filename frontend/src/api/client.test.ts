import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface MemoryStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  clear(): void;
  key(index: number): string | null;
  readonly length: number;
  readonly dump: Record<string, string>;
}

function memoryStorage(): MemoryStorage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => (map.has(key) ? (map.get(key) as string) : null),
    setItem: (key, value) => void map.set(key, String(value)),
    removeItem: (key) => void map.delete(key),
    clear: () => map.clear(),
    key: (index) => [...map.keys()][index] ?? null,
    get length() {
      return map.size;
    },
    get dump() {
      return Object.fromEntries(map);
    }
  };
}

function installBrowser(storage: MemoryStorage, tabName = "") {
  const local = memoryStorage();
  const win = { name: tabName, localStorage: local };
  vi.stubGlobal("window", win);
  vi.stubGlobal("sessionStorage", storage);
  vi.stubGlobal("localStorage", local);
  return win;
}

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("per-tab clientId", () => {
  it("is a stable 24-char hex id stored in sessionStorage", async () => {
    const storage = memoryStorage();
    installBrowser(storage);
    const { getClientId } = await import("./client");

    const first = getClientId();
    expect(first).toMatch(/^[0-9a-f]{24}$/);
    expect(getClientId()).toBe(first);
    expect(storage.dump["mca-client-id"]).toBe(first);
    expect(Object.keys(storage.dump).sort()).toEqual(["mca-client-id", "mca-client-tab"]);
  });

  it("survives a reload in the same tab (sessionStorage + window.name match)", async () => {
    const storage = memoryStorage();
    const win = installBrowser(storage);
    const firstModule = await import("./client");
    const id = firstModule.getClientId();
    const tabName = win.name;

    vi.resetModules();
    installBrowser(storage, tabName);
    const secondModule = await import("./client");
    expect(secondModule.getClientId()).toBe(id);
  });

  it("re-keys a duplicated tab whose sessionStorage was cloned", async () => {
    const originalStorage = memoryStorage();
    const originalWindow = installBrowser(originalStorage);
    const firstModule = await import("./client");
    const originalId = firstModule.getClientId();
    const originalTabName = originalWindow.name;

    // Browser duplicated the tab: sessionStorage is cloned, window.name is new.
    const clonedStorage = memoryStorage();
    for (const [k, v] of Object.entries(originalStorage.dump)) clonedStorage.setItem(k, v);
    vi.resetModules();
    const clonedWindow = installBrowser(clonedStorage, "");
    const secondModule = await import("./client");
    const cloneId = secondModule.getClientId();

    expect(clonedWindow.name).not.toBe(originalTabName);
    expect(cloneId).not.toBe(originalId);
    expect(secondModule.getClientId()).toBe(cloneId);
    expect(originalStorage.dump["mca-client-id"]).toBe(originalId);
  });

  it("falls back to a per-page in-memory id when storage throws", async () => {
    const broken = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      }
    };
    installBrowser(broken as unknown as MemoryStorage);
    const first = await import("./client");
    const id = first.getClientId();
    expect(id).toMatch(/^[0-9a-f]{24}$/);
    expect(first.getClientId()).toBe(id);
  });
});

describe("requestHeaders and API methods", () => {
  it("adds x-client-id and auth headers", async () => {
    const storage = memoryStorage();
    installBrowser(storage);
    const { getClientId, requestHeaders } = await import("./client");
    const { useAuth } = await import("../state/auth");
    useAuth.getState().setAuth("tok-123", "u1", "alice");

    expect(requestHeaders("/api/dies/x/annotations")).toEqual({
      Authorization: "Bearer tok-123",
      "x-client-id": getClientId()
    });
    expect(requestHeaders("/api/dies/x/annotations", true)).toEqual({
      Authorization: "Bearer tok-123",
      "Content-Type": "application/json",
      "x-client-id": getClientId()
    });
  });

  it("sends x-client-id on every API helper", async () => {
    const storage = memoryStorage();
    installBrowser(storage);
    const client = await import("./client");
    const clientId = client.getClientId();
    const seen: Array<{ method: string; headers: Record<string, string> }> = [];
    vi.stubGlobal("fetch", async (_path: string, init: RequestInit = {}) => {
      seen.push({
        method: init.method ?? "GET",
        headers: { ...(init.headers as Record<string, string>) }
      });
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    });

    await client.apiGet("/api/a");
    await client.apiPut("/api/a", {});
    await client.apiPatch("/api/a", {});
    await client.apiPost("/api/a", {});
    await client.apiDelete("/api/a");
    await client.apiUpload("/api/a", new FormData());

    expect(seen).toHaveLength(6);
    for (const call of seen) {
      expect(call.headers["x-client-id"]).toBe(clientId);
    }
    expect(seen[0].headers["Content-Type"]).toBeUndefined();
    expect(seen[1].headers["Content-Type"]).toBe("application/json");
    expect(seen[4].headers["Content-Type"]).toBeUndefined();
    expect(seen[5].headers["Content-Type"]).toBeUndefined();
  });
});
