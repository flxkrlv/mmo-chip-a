import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { CellDetectionJob, CellImagingJob, MLInferenceJob } from "shared";
import type { QueryClient } from "@tanstack/react-query";
import { annotationKeys } from "./annotations";
import { dieKeys } from "./dies";
import { getAuthToken } from "../state/auth";
import { getClientId } from "./client";
import { useOnlineUsers, type OnlineUser } from "../state/onlineUsers";
import { useRemoteCursors } from "../state/remoteCursors";
import { CURSOR_THROTTLE_MS } from "../lib/remoteCursors";

// ── Connection (shared singleton) ────────────────────────────────────
//
// One WebSocket per page is plenty. `subscribeToDie` counts subscribers
// per die and reconnects on demand; when the last subscriber unmounts we
// close the socket so dev refreshes don't leak connections.

export type DieSocketMessage =
  | { type: "annotations"; dieId: string; rev: number }
  | { type: "mlJob"; dieId: string; job: MLInferenceJob }
  | { type: "cellJob"; dieId: string; job: CellDetectionJob }
  | { type: "imagingJob"; dieId: string; job: CellImagingJob }
  | { type: "die"; dieId: string }
  | { type: "user/list"; users: Array<{ userId: string; username: string; dieId: string | null; tool: string | null }> }
  | { type: "user/online"; userId: string; username: string; dieId: string | null; tool: string | null }
  | { type: "user/offline"; userId: string }
  | { type: "user/status"; userId: string; dieId: string | null; tool: string | null }
  | {
      type: "cursor:move";
      dieId: string;
      clientId: string;
      userId: string;
      username: string;
      x: number;
      y: number;
    }
  | { type: "cursor:leave"; dieId: string; clientId: string }
  | { type: "mcp/access" }
  | { type: "mcp/prompts" }
  | { type: "globalSettings"; rev: number }
  | { type: "userSettings"; userId: string; rev: number }
  | { type: "projectSettings"; dieId: string; rev: number }
  | { type: "userProjectSettings"; userId: string; dieId: string; rev: number }
  | { type: "pong" };

type MessageHandler = (msg: DieSocketMessage) => void;

interface Connection {
  socket: WebSocket;
  subscribers: Set<MessageHandler>;
  /** Per-die subscriber refcount — a die stays subscribed on the wire while
   *  any consumer (annotations, ML job, …) still wants it. */
  dieRefs: Map<string, number>;
  /** Refcount of consumers asking for this connection to stay alive. */
  refcount: number;
}

let active: Connection | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

function buildUrl(): string {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  const token = getAuthToken();
  const clientId = encodeURIComponent(getClientId());
  if (token) {
    return `${proto}//${window.location.host}/api/ws?token=${encodeURIComponent(token)}&clientId=${clientId}`;
  }
  return `${proto}//${window.location.host}/api/ws?clientId=${clientId}`;
}

function clearReconnectTimer(): void {
  if (reconnectTimer !== null) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function openSocket(conn: Connection): WebSocket {
  const socket = new WebSocket(buildUrl());
  conn.socket = socket;

  socket.addEventListener("open", () => {
    if (conn.socket !== socket) return;
    // Resubscribe to any dies that were requested before the socket opened.
    for (const dieId of conn.dieRefs.keys()) {
      socket.send(JSON.stringify({ type: "subscribe", dieId }));
    }
  });

  socket.addEventListener("message", (event) => {
    if (conn.socket !== socket) return;
    let msg: DieSocketMessage;
    try {
      msg = JSON.parse(event.data) as DieSocketMessage;
    } catch {
      return;
    }
    for (const cb of conn.subscribers) cb(msg);
  });

  const scheduleReconnect = () => {
    if (conn.socket !== socket) return; // a newer socket already took over
    if (active !== conn || conn.refcount === 0) return;
    if (reconnectTimer !== null) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (active !== conn || conn.refcount === 0) return;
      openSocket(conn);
    }, 1000);
  };

  socket.addEventListener("close", () => {
    clearCursorThrottles();
    // Cursors are ephemeral: drop peers' stale pointers now; a reconnect
    // resubscribes and receives the server's snapshot of live cursors.
    useRemoteCursors.getState().clearAll();
    scheduleReconnect();
  });
  socket.addEventListener("error", () => {
    try {
      socket.close();
    } catch {
      // ignore
    }
  });

  return socket;
}

function connect(): Connection {
  const conn: Connection = {
    socket: null as unknown as WebSocket,
    subscribers: new Set(),
    dieRefs: new Map(),
    refcount: 0
  };
  openSocket(conn);
  return conn;
}

function ensureConnection(): Connection {
  if (!active) {
    clearReconnectTimer();
    active = connect();
  }
  return active;
}

function sendJson(conn: Connection, payload: unknown) {
  if (conn.socket.readyState !== WebSocket.OPEN) return;
  conn.socket.send(JSON.stringify(payload));
}

/**
 * Subscribe to realtime messages for a die. The handler receives every
 * message (annotations + ML job); callers filter by `type`/`dieId`. Returns
 * an unsubscribe function. Multiple consumers may subscribe to the same die
 * — the wire subscription is refcounted so one unmount doesn't silence the
 * others.
 */
export function subscribeToDie(
  dieId: string,
  handler: MessageHandler
): () => void {
  const conn = ensureConnection();
  conn.refcount += 1;
  conn.subscribers.add(handler);

  const prev = conn.dieRefs.get(dieId) ?? 0;
  conn.dieRefs.set(dieId, prev + 1);
  if (prev === 0) sendJson(conn, { type: "subscribe", dieId });

  return () => {
    conn.subscribers.delete(handler);
    const count = (conn.dieRefs.get(dieId) ?? 1) - 1;
    if (count <= 0) {
      conn.dieRefs.delete(dieId);
      sendJson(conn, { type: "unsubscribe", dieId });
    } else {
      conn.dieRefs.set(dieId, count);
    }
    conn.refcount -= 1;
    if (conn.refcount === 0 && active === conn) {
      clearReconnectTimer();
      try {
        conn.socket.close();
      } catch {
        // ignore
      }
      active = null;
    }
  };
}

/**
 * Subscribe to annotation-change events for a die and invalidate the
 * TanStack query whenever the backend reports a newer revision than what's
 * in the cache. Falls back gracefully if the WS disconnects — the next
 * mutation's `invalidateQueries` will sync the cache anyway.
 */
export function useAnnotationsWebSocket(dieId: string | undefined): void {
  const qc = useQueryClient();

  useEffect(() => {
    if (!dieId) return;
    const onAnnotations = annotationInvalidator(qc, dieId);
    const unsub = subscribeToDie(dieId, (msg) => {
      // Die properties changed somewhere (every client hears it once, here):
      // the library / scale of this die or of one it shares cells with.
      if (msg.type === "die") void qc.invalidateQueries({ queryKey: dieKeys.all });
      else onAnnotations(msg);
    });
    return () => {
      unsub();
      disposeAnnotationInvalidator(qc, dieId);
    };
  }, [dieId, qc]);
}

/** `useAnnotationsWebSocket` for a set of other dies — the ones a page's cell
 *  library draws on — minus the die-properties handling. */
export function useAnnotationsWebSocketMany(dieIds: readonly string[]): void {
  const qc = useQueryClient();
  const key = dieIds.join(",");
  useEffect(() => {
    if (!key) return;
    const ids = key.split(",");
    const unsubs = ids.map((id) => subscribeToDie(id, annotationInvalidator(qc, id)));
    return () => {
      unsubs.forEach((u) => u());
      ids.forEach((id) => disposeAnnotationInvalidator(qc, id));
    };
  }, [key, qc]);
}

/** Bursts of writes (drag/marquee commits) arrive as several revs; refetch
 *  once after the burst instead of downloading the whole document each time.
 *  While the tab is hidden the refetch is deferred and flushed on visibility
 *  or focus — `queryClient` disables refetchOnWindowFocus, so the catch-up
 *  must be explicit or hidden-tab changes are lost. */
const ANNOTATION_INVALIDATION_DEBOUNCE_MS = 150;

interface PendingInvalidation {
  qc: QueryClient;
  rev: number;
  timer: ReturnType<typeof setTimeout> | null;
}

const pendingInvalidations = new Map<string, PendingInvalidation>();
let invalidationListenersInstalled = false;

function isHidden(): boolean {
  return typeof document !== "undefined" && document.hidden === true;
}

function installInvalidationListeners(): void {
  if (invalidationListenersInstalled) return;
  if (typeof document === "undefined") return;
  invalidationListenersInstalled = true;
  document.addEventListener("visibilitychange", () => {
    if (!isHidden()) flushAnnotationInvalidations();
  });
  if (typeof window !== "undefined") {
    window.addEventListener("focus", () => flushAnnotationInvalidations());
  }
}

export function annotationInvalidator(qc: QueryClient, dieId: string): MessageHandler {
  return (msg) => {
    if (msg.type !== "annotations" || msg.dieId !== dieId) return;
    const current = qc.getQueryData<{ rev?: number }>(annotationKeys.forDie(dieId));
    if (current && typeof current.rev === "number" && current.rev >= msg.rev) {
      // We already have this revision or newer — likely our own mutation.
      return;
    }
    scheduleAnnotationInvalidation(qc, dieId, msg.rev);
  };
}

export function scheduleAnnotationInvalidation(
  qc: QueryClient,
  dieId: string,
  rev: number
): void {
  installInvalidationListeners();
  const current = qc.getQueryData<{ rev?: number }>(annotationKeys.forDie(dieId));
  if (current && typeof current.rev === "number" && current.rev >= rev) return;

  const existing = pendingInvalidations.get(dieId);
  if (existing?.timer !== null && existing?.timer !== undefined) clearTimeout(existing.timer);
  const pendingRev = Math.max(existing?.rev ?? 0, rev);

  if (isHidden()) {
    pendingInvalidations.set(dieId, { qc, rev: pendingRev, timer: null });
    return;
  }

  const timer = setTimeout(() => {
    const entry = pendingInvalidations.get(dieId);
    if (!entry || entry.timer !== timer) return;
    pendingInvalidations.delete(dieId);
    const cached = entry.qc.getQueryData<{ rev?: number }>(annotationKeys.forDie(dieId));
    if (cached && typeof cached.rev === "number" && cached.rev >= entry.rev) return;
    void entry.qc.invalidateQueries({ queryKey: annotationKeys.forDie(dieId) });
  }, ANNOTATION_INVALIDATION_DEBOUNCE_MS);
  pendingInvalidations.set(dieId, { qc, rev: pendingRev, timer });
}

/** Highest annotation rev waiting on a debounced or hidden-tab refetch. */
export function getPendingAnnotationRev(dieId: string): number | undefined {
  return pendingInvalidations.get(dieId)?.rev;
}

/** Flush deferred invalidations (tab became visible / focused). */
export function flushAnnotationInvalidations(): void {
  for (const [dieId, entry] of [...pendingInvalidations]) {
    if (entry.timer !== null) clearTimeout(entry.timer);
    pendingInvalidations.delete(dieId);
    const cached = entry.qc.getQueryData<{ rev?: number }>(annotationKeys.forDie(dieId));
    if (cached && typeof cached.rev === "number" && cached.rev >= entry.rev) continue;
    void entry.qc.invalidateQueries({ queryKey: annotationKeys.forDie(dieId) });
  }
}

/**
 * Drop a pending invalidation after the cache adopted a server rev that
 * already covers it. Composite mutations (batch/reply) must not advance the
 * cached rev without the server document, so they use invalidate instead.
 */
export function clearPendingAnnotationRev(dieId: string, upToRev: number): void {
  const entry = pendingInvalidations.get(dieId);
  if (!entry || entry.rev > upToRev) return;
  if (entry.timer !== null) clearTimeout(entry.timer);
  pendingInvalidations.delete(dieId);
}

/**
 * Consumer unmounted: cancel a pending debounce timer and mark the query
 * stale without forcing a refetch. The next mount/refetch catches up.
 */
export function disposeAnnotationInvalidator(qc: QueryClient, dieId: string): void {
  const entry = pendingInvalidations.get(dieId);
  if (!entry || entry.qc !== qc) return;
  if (entry.timer !== null) clearTimeout(entry.timer);
  pendingInvalidations.delete(dieId);
  void qc.invalidateQueries({
    queryKey: annotationKeys.forDie(dieId),
    refetchType: "none"
  });
}

/**
 * Subscribe to ALL WebSocket messages (not filtered by die). Returns an
 * unsubscribe function. Used for global messages (presence, etc.).
 */
export function subscribeGlobal(
  handler: (msg: DieSocketMessage) => void
): () => void {
  const conn = ensureConnection();
  conn.refcount += 1;
  conn.subscribers.add(handler);

  return () => {
    conn.subscribers.delete(handler);
    conn.refcount -= 1;
    if (conn.refcount === 0 && active === conn) {
      clearReconnectTimer();
      try {
        conn.socket.close();
      } catch {
        // ignore
      }
      active = null;
    }
  };
}

/** Send a status update to the server (what die/tool the user is on). */
export function sendStatus(dieId: string | null, tool: string | null): void {
  const conn = active;
  if (!conn) return;
  sendJson(conn, { type: "status", dieId, tool });
}

// ── Ephemeral remote cursors (F051) ──────────────────────────────────
//
// Pointer moves fire far faster than a cursor needs to travel: throttle per
// die to one message per CURSOR_THROTTLE_MS (40 ms ≈ 25 Hz) with a trailing
// update so the last position always lands.

interface CursorThrottleEntry {
  lastSent: number;
  timer: ReturnType<typeof setTimeout> | null;
  pending: { x: number; y: number } | null;
}

const cursorThrottles = new Map<string, CursorThrottleEntry>();

function clearCursorThrottles(): void {
  for (const entry of cursorThrottles.values()) {
    if (entry.timer !== null) clearTimeout(entry.timer);
  }
  cursorThrottles.clear();
}

/** Throttled cursor position update in world/project coordinates. */
export function sendCursorMove(dieId: string, x: number, y: number): void {
  if (!dieId || !Number.isFinite(x) || !Number.isFinite(y)) return;
  const conn = active;
  if (!conn) return;
  if (conn.socket.readyState !== WebSocket.OPEN) return;

  const now = Date.now();
  let entry = cursorThrottles.get(dieId);
  if (!entry) {
    entry = { lastSent: 0, timer: null, pending: null };
    cursorThrottles.set(dieId, entry);
  }
  const sendNow = (point: { x: number; y: number }) => {
    const current = active;
    if (!current) return;
    entry!.lastSent = Date.now();
    sendJson(current, { type: "cursor:move", dieId, x: point.x, y: point.y });
  };

  const elapsed = now - entry.lastSent;
  if (elapsed >= CURSOR_THROTTLE_MS) {
    if (entry.timer !== null) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    entry.pending = null;
    sendNow({ x, y });
    return;
  }
  entry.pending = { x, y };
  if (entry.timer === null) {
    entry.timer = setTimeout(() => {
      const target = cursorThrottles.get(dieId);
      if (!target) return;
      target.timer = null;
      const point = target.pending;
      target.pending = null;
      if (point) {
        const current = active;
        if (!current) return;
        target.lastSent = Date.now();
        sendJson(current, { type: "cursor:move", dieId, x: point.x, y: point.y });
      }
    }, CURSOR_THROTTLE_MS - elapsed);
  }
}

/** Explicitly remove this tab's cursor from a die (pointer leave/unmount). */
export function sendCursorLeave(dieId: string): void {
  if (!dieId) return;
  const entry = cursorThrottles.get(dieId);
  if (entry) {
    if (entry.timer !== null) clearTimeout(entry.timer);
    cursorThrottles.delete(dieId);
  }
  const conn = active;
  if (!conn) return;
  sendJson(conn, { type: "cursor:leave", dieId });
}

/**
 * Subscribe to user presence events (online/offline/status) on the shared
 * WebSocket. Returns an unsubscribe function. Call once at app init.
 */
export function subscribePresence(): () => void {
  return subscribeGlobal((msg) => {
    if (msg.type === "user/list") {
      const users: OnlineUser[] = msg.users.map((u) => ({
        userId: u.userId,
        username: u.username,
        dieId: u.dieId,
        tool: u.tool
      }));
      useOnlineUsers.getState().setUsers(users);
    } else if (msg.type === "user/online") {
      const user: OnlineUser = {
        userId: msg.userId,
        username: msg.username,
        dieId: msg.dieId,
        tool: msg.tool
      };
      useOnlineUsers.getState().addUser(user);
    } else if (msg.type === "user/offline") {
      useOnlineUsers.getState().removeUser(msg.userId);
    } else if (msg.type === "user/status") {
      useOnlineUsers.getState().updateUser(msg.userId, msg.dieId, msg.tool);
    }
  });
}

/** React hook version of subscribePresence. */
export function usePresenceWebSocket(): void {
  useEffect(() => subscribePresence(), []);
}

/** Test-only reset of module-level socket/invalidation state. */
export function __resetRealtimeForTests(): void {
  clearReconnectTimer();
  clearCursorThrottles();
  for (const entry of pendingInvalidations.values()) {
    if (entry.timer !== null) clearTimeout(entry.timer);
  }
  pendingInvalidations.clear();
  try {
    active?.socket.close();
  } catch {
    // ignore
  }
  active = null;
}
