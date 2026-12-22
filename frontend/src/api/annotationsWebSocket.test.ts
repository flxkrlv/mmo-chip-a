import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";

type Listener = (event: Record<string, unknown>) => void;

class FakeSocket {
  static OPEN = 1;
  static CLOSED = 3;
  static instances: FakeSocket[] = [];

  url: string;
  readyState = 0;
  sent: unknown[] = [];
  closedByClient = false;
  private listeners = new Map<string, Listener[]>();

  constructor(url: string) {
    this.url = url;
    FakeSocket.instances.push(this);
  }

  addEventListener(type: string, cb: Listener) {
    const list = this.listeners.get(type) ?? [];
    list.push(cb);
    this.listeners.set(type, list);
  }

  send(data: string) {
    this.sent.push(JSON.parse(data));
  }

  close() {
    this.closedByClient = true;
    if (this.readyState === FakeSocket.CLOSED) return;
    this.readyState = FakeSocket.CLOSED;
    this.emit("close", {});
  }

  private emit(type: string, event: Record<string, unknown>) {
    for (const cb of [...(this.listeners.get(type) ?? [])]) cb(event);
  }

  open() {
    this.readyState = FakeSocket.OPEN;
    this.emit("open", {});
  }

  message(msg: unknown) {
    this.emit("message", { data: JSON.stringify(msg) });
  }

  serverClose() {
    this.readyState = FakeSocket.CLOSED;
    this.emit("close", {});
  }
}

class FakeDocument extends EventTarget {
  hidden = false;
}

interface FakeWindow extends EventTarget {
  name: string;
  location: { protocol: string; host: string };
}

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
    clear: () => map.clear()
  };
}

let doc: FakeDocument;
let win: FakeWindow;
const unsubs: Array<() => void> = [];

function installBrowser(): void {
  doc = new FakeDocument();
  const local = memoryStorage();
  win = Object.assign(new EventTarget(), {
    name: "",
    location: { protocol: "http:", host: "chip.local:3000" },
    localStorage: local
  });
  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", win);
  vi.stubGlobal("sessionStorage", memoryStorage());
  vi.stubGlobal("localStorage", local);
  vi.stubGlobal("WebSocket", FakeSocket);
}

function dieAnnotations(rev: number) {
  return { version: 2 as const, rev, nets: [], cellTypes: [], cells: [], grids: [] };
}

beforeEach(() => {
  FakeSocket.instances = [];
  unsubs.length = 0;
  vi.useFakeTimers();
  vi.resetModules();
  installBrowser();
});

afterEach(async () => {
  const realtime = await import("./annotationsWebSocket");
  realtime.__resetRealtimeForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("WebSocket clientId + lifecycle", () => {
  it("puts the per-tab clientId on the socket URL and resubscribes on open", async () => {
    const { useAuth } = await import("../state/auth");
    useAuth.getState().setAuth("tok-abc", "u1", "alice");
    const { getClientId } = await import("./client");
    const { subscribeToDie } = await import("./annotationsWebSocket");

    unsubs.push(subscribeToDie("d1", () => {}));
    expect(FakeSocket.instances).toHaveLength(1);
    const socket = FakeSocket.instances[0];
    const url = new URL(socket.url);
    expect(url.pathname).toBe("/api/ws");
    expect(url.searchParams.get("clientId")).toBe(getClientId());
    expect(url.searchParams.get("token")).toBe("tok-abc");

    socket.open();
    expect(socket.sent).toContainEqual({ type: "subscribe", dieId: "d1" });
  });

  it("reconnects after an unexpected close, resubscribes, and cancels on last unsubscribe", async () => {
    const { subscribeToDie } = await import("./annotationsWebSocket");
    const received: unknown[] = [];
    const unsub = subscribeToDie("d1", (msg) => received.push(msg));
    unsubs.push(unsub);

    const first = FakeSocket.instances[0];
    first.open();
    first.message({ type: "annotations", dieId: "d1", rev: 2 });
    expect(received).toHaveLength(1);

    first.serverClose();
    vi.advanceTimersByTime(999);
    expect(FakeSocket.instances).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(FakeSocket.instances).toHaveLength(2);

    const second = FakeSocket.instances[1];
    expect(second.url).toBe(first.url);
    second.open();
    expect(second.sent).toContainEqual({ type: "subscribe", dieId: "d1" });
    second.message({ type: "annotations", dieId: "d1", rev: 3 });
    expect(received).toHaveLength(2);

    unsub();
    expect(second.closedByClient).toBe(true);
    vi.advanceTimersByTime(5000);
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it("cancels a pending reconnect when the last subscriber leaves", async () => {
    const { subscribeToDie } = await import("./annotationsWebSocket");
    const unsub = subscribeToDie("d1", () => {});
    unsubs.push(unsub);
    FakeSocket.instances[0].open();
    FakeSocket.instances[0].serverClose();
    vi.advanceTimersByTime(500);
    unsub();
    vi.advanceTimersByTime(5000);
    expect(FakeSocket.instances).toHaveLength(1);
  });
});

describe("annotation invalidation debounce and hidden tabs", () => {
  it("coalesces bursts into one trailing invalidation after 150 ms", async () => {
    const { annotationKeys } = await import("./annotations");
    const { annotationInvalidator, getPendingAnnotationRev } = await import("./annotationsWebSocket");
    const qc = new QueryClient();
    qc.setQueryData(annotationKeys.forDie("d1"), dieAnnotations(1));
    const spy = vi.spyOn(qc, "invalidateQueries");
    const handler = annotationInvalidator(qc, "d1");

    handler({ type: "annotations", dieId: "d1", rev: 2 });
    handler({ type: "annotations", dieId: "d1", rev: 3 });
    handler({ type: "annotations", dieId: "d1", rev: 4 });
    expect(getPendingAnnotationRev("d1")).toBe(4);
    vi.advanceTimersByTime(149);
    expect(spy).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0]).toMatchObject({ queryKey: annotationKeys.forDie("d1") });
    expect(getPendingAnnotationRev("d1")).toBeUndefined();
  });

  it("ignores revisions already in the cache", async () => {
    const { annotationKeys } = await import("./annotations");
    const { annotationInvalidator, getPendingAnnotationRev } = await import("./annotationsWebSocket");
    const qc = new QueryClient();
    qc.setQueryData(annotationKeys.forDie("d1"), dieAnnotations(5));
    const spy = vi.spyOn(qc, "invalidateQueries");
    const handler = annotationInvalidator(qc, "d1");

    handler({ type: "annotations", dieId: "d1", rev: 4 });
    handler({ type: "annotations", dieId: "d1", rev: 5 });
    vi.advanceTimersByTime(500);
    expect(spy).not.toHaveBeenCalled();
    expect(getPendingAnnotationRev("d1")).toBeUndefined();
  });

  it("defers while hidden and flushes on visibilitychange and focus", async () => {
    const { annotationKeys } = await import("./annotations");
    const { annotationInvalidator, getPendingAnnotationRev } = await import("./annotationsWebSocket");
    const qc = new QueryClient();
    qc.setQueryData(annotationKeys.forDie("d1"), dieAnnotations(1));
    const spy = vi.spyOn(qc, "invalidateQueries");
    const handler = annotationInvalidator(qc, "d1");

    doc.hidden = true;
    handler({ type: "annotations", dieId: "d1", rev: 2 });
    handler({ type: "annotations", dieId: "d1", rev: 3 });
    vi.advanceTimersByTime(5000);
    expect(spy).not.toHaveBeenCalled();
    expect(getPendingAnnotationRev("d1")).toBe(3);

    doc.hidden = false;
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(getPendingAnnotationRev("d1")).toBeUndefined();

    doc.hidden = true;
    handler({ type: "annotations", dieId: "d1", rev: 4 });
    win.dispatchEvent(new Event("focus"));
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("drops the timer on unmount and marks the query stale without refetch", async () => {
    const { annotationKeys } = await import("./annotations");
    const { annotationInvalidator, disposeAnnotationInvalidator } = await import("./annotationsWebSocket");
    const qc = new QueryClient();
    qc.setQueryData(annotationKeys.forDie("d1"), dieAnnotations(1));
    const spy = vi.spyOn(qc, "invalidateQueries");
    const handler = annotationInvalidator(qc, "d1");

    handler({ type: "annotations", dieId: "d1", rev: 2 });
    disposeAnnotationInvalidator(qc, "d1");
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0]).toMatchObject({
      queryKey: annotationKeys.forDie("d1"),
      refetchType: "none"
    });
    vi.advanceTimersByTime(1000);
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe("ephemeral cursor throttling", () => {
  it("sends immediately, throttles bursts to 40 ms and lands the last position", async () => {
    const { subscribeToDie, sendCursorMove } = await import("./annotationsWebSocket");
    const unsub = subscribeToDie("d1", () => {});
    unsubs.push(unsub);
    const socket = FakeSocket.instances[0];
    socket.open();
    socket.sent.length = 0;

    sendCursorMove("d1", 1, 2);
    expect(socket.sent).toEqual([{ type: "cursor:move", dieId: "d1", x: 1, y: 2 }]);

    sendCursorMove("d1", 3, 4);
    sendCursorMove("d1", 5, 6);
    vi.advanceTimersByTime(39);
    expect(socket.sent).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(socket.sent).toEqual([
      { type: "cursor:move", dieId: "d1", x: 1, y: 2 },
      { type: "cursor:move", dieId: "d1", x: 5, y: 6 }
    ]);

    // At t=40 the trailing send refreshed lastSent, so a new move waits again.
    sendCursorMove("d1", 7, 8);
    expect(socket.sent).toHaveLength(2);
    vi.advanceTimersByTime(40);
    expect(socket.sent).toHaveLength(3);
    expect(socket.sent[2]).toEqual({ type: "cursor:move", dieId: "d1", x: 7, y: 8 });
  });

  it("keeps throttles isolated per die", async () => {
    const { subscribeToDie, sendCursorMove } = await import("./annotationsWebSocket");
    const unsubD1 = subscribeToDie("d1", () => {});
    const unsubD2 = subscribeToDie("d2", () => {});
    unsubs.push(unsubD1, unsubD2);
    const socket = FakeSocket.instances[0];
    socket.open();
    socket.sent.length = 0;

    sendCursorMove("d1", 1, 1);
    sendCursorMove("d2", 2, 2);
    expect(socket.sent).toEqual([
      { type: "cursor:move", dieId: "d1", x: 1, y: 1 },
      { type: "cursor:move", dieId: "d2", x: 2, y: 2 }
    ]);
  });

  it("sendCursorLeave cancels a pending trailing move and emits leave", async () => {
    const { subscribeToDie, sendCursorMove, sendCursorLeave } = await import("./annotationsWebSocket");
    const unsub = subscribeToDie("d1", () => {});
    unsubs.push(unsub);
    const socket = FakeSocket.instances[0];
    socket.open();
    socket.sent.length = 0;

    sendCursorMove("d1", 1, 1);
    sendCursorMove("d1", 2, 2);
    sendCursorLeave("d1");
    vi.advanceTimersByTime(100);
    expect(socket.sent).toEqual([
      { type: "cursor:move", dieId: "d1", x: 1, y: 1 },
      { type: "cursor:leave", dieId: "d1" }
    ]);
  });

  it("ignores invalid coordinates and drops pending throttles on socket close", async () => {
    const { subscribeToDie, sendCursorMove } = await import("./annotationsWebSocket");
    const { useRemoteCursors, ingestRemoteCursor } = await import("../state/remoteCursors");
    const unsub = subscribeToDie("d1", () => {});
    unsubs.push(unsub);
    const socket = FakeSocket.instances[0];
    socket.open();
    socket.sent.length = 0;

    sendCursorMove("d1", Number.NaN, 1);
    sendCursorMove("d1", 1, Number.POSITIVE_INFINITY);
    sendCursorMove("", 1, 1);
    expect(socket.sent).toHaveLength(0);

    ingestRemoteCursor("d1", {
      type: "cursor:move",
      dieId: "d1",
      clientId: "peer",
      userId: "u2",
      username: "bob",
      x: 4,
      y: 5
    });
    expect(Object.keys(useRemoteCursors.getState().byDie.d1)).toEqual(["peer"]);

    sendCursorMove("d1", 1, 1);
    sendCursorMove("d1", 2, 2);
    socket.serverClose();
    vi.advanceTimersByTime(100);
    expect(socket.sent).toEqual([{ type: "cursor:move", dieId: "d1", x: 1, y: 1 }]);
    expect(useRemoteCursors.getState().byDie).toEqual({});
  });
});
