import type { Server as HttpServer } from "node:http";
import type { CellDetectionJob, CellImagingJob, MLInferenceJob } from "shared";
import { WebSocketServer, type WebSocket } from "ws";
import type { AuthPayload } from "./types.js";
import { readDieRecord } from "./store.js";

/**
 * Realtime change broadcaster + presence.
 *
 * Protocol:
 *   client → server :  { "type": "subscribe",   "dieId": "<id>" }
 *                      { "type": "unsubscribe", "dieId": "<id>" }
 *                      { "type": "status",      "dieId": "<id>|null", "tool": "<tool>|null" }
 *                      { "type": "cursor:move", "dieId": "<id>", "x": <number>, "y": <number> }
 *                      { "type": "cursor:leave","dieId": "<id>" }
 *                      { "type": "ping" }
 *   server → client :  { "type": "annotations", "dieId": "<id>", "rev": <number> }
 *                      { "type": "mlJob",       "dieId": "<id>", "job": <MLInferenceJob> }
 *                      { "type": "cellJob",     "dieId": "<id>", "job": <CellDetectionJob> }
 *                      { "type": "imagingJob",  "dieId": "<id>", "job": <CellImagingJob> }
 *                      { "type": "user/online",  "userId": "<id>", "username": "<name>",
 *                                                          "dieId": "<id>|null", "tool": "<tool>|null" }
 *                      { "type": "user/offline", "userId": "<id>" }
 *                      { "type": "user/status",  "userId": "<id>", "dieId": "<id>|null",
 *                                                          "tool": "<tool>|null" }
 *                      { "type": "cursor:move",  "dieId": "<id>", "clientId": "<id>",
 *                                                "userId": "<id>", "username": "<name>",
 *                                                "x": <number>, "y": <number> }
 *                      { "type": "cursor:leave", "dieId": "<id>", "clientId": "<id>" }
 *                      { "type": "mcp/access" }   (any die's MCP access changed)
 *                      { "type": "mcp/prompts" }  (ask_user prompt queue changed)
 *                      { "type": "globalSettings", "rev": <number> }
 *                      { "type": "userSettings", "userId": "<id>", "rev": <number> }
 *                      { "type": "projectSettings", "dieId": "<id>", "rev": <number> }
 *                      { "type": "userProjectSettings", "userId": "<id>", "dieId": "<id>", "rev": <number> }
 *                      { "type": "pong" }
 *
 * Auth: token in query string (`?token=<jwt>`). Invalid token → connection closed.
 * `?clientId=<per-tab id>` (optional, max 128 chars) lets annotation broadcasts
 * skip the tab that made the write; clients without it still receive every event.
 */

type ServerMessage =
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

type ClientMessage =
  | { type: "subscribe"; dieId: string }
  | { type: "unsubscribe"; dieId: string }
  | { type: "status"; dieId: string | null; tool: string | null }
  | { type: "cursor:move"; dieId: string; x: number; y: number }
  | { type: "cursor:leave"; dieId: string }
  | { type: "ping" };

interface Subscription {
  socket: WebSocket;
  userId: string;
  username: string;
  /** Per-tab id from `?clientId=…`; used only to suppress annotation echo
   *  events for the tab that made the write, never for authentication. */
  clientId: string | null;
  /** Per-connection key for ephemeral cursors (clientId, or anon:<seq>). */
  cursorKey: string;
  dies: Set<string>;
  dieId: string | null;
  tool: string | null;
  lastCursorAt: number;
}

interface CursorEntry {
  dieId: string;
  clientId: string;
  userId: string;
  username: string;
  x: number;
  y: number;
  socket: WebSocket;
  expiresAt: number;
}

export interface WebSocketBroadcasterOptions {
  /** Data root used to verify a die exists before accepting cursor updates. */
  dataRoot?: string;
  /** Ephemeral cursor lifetime (default 5000 ms). */
  cursorTtlMs?: number;
  /** Expired-cursor sweep cadence (default 1000 ms). */
  cursorSweepMs?: number;
}

const DEFAULT_CURSOR_TTL_MS = 5000;
const DEFAULT_CURSOR_SWEEP_MS = 1000;
/** Server-side floor between cursor updates from one socket. */
export const CURSOR_MIN_INTERVAL_MS = 30;
/** Cursor world coordinates are bounded to reject garbage early. */
export const MAX_CURSOR_COORD = 10_000_000;
const MAX_DIE_ID_CHARS = 128;
const MAX_CLIENT_MESSAGE_CHARS = 8192;

export interface AnnotationBroadcaster {
  /** Notify subscribed clients that a die's annotations advanced to `rev`.
   *  `originClientId` (when known) skips the tab that made the write. */
  emitAnnotationChange(dieId: string, rev: number, originClientId?: string | null): void;
  /** Push an ML inference job-state change to subscribed clients. */
  emitMLJob(job: MLInferenceJob): void;
  /** Tell every client that an MCP access request / decision changed. */
  emitMcpAccess(): void;
  /** Tell every client that the pending ask_user prompt queue changed. */
  emitMcpPrompts(): void;
  /** Global settings advanced to `rev`. */
  emitGlobalSettingsChange(rev: number, originClientId?: string | null): void;
  /** Personal account settings changed for `userId` (only that user's sockets). */
  emitUserSettingsChange(userId: string, rev: number, originClientId?: string | null): void;
  /** Project-shared settings advanced for `dieId`. */
  emitProjectSettingsChange(dieId: string, rev: number, originClientId?: string | null): void;
  /** Personal per-project settings changed (only that user's sockets). */
  emitUserProjectSettingsChange(
    userId: string,
    dieId: string,
    rev: number,
    originClientId?: string | null
  ): void;
  /** Push a cell-detection job-state change to subscribed clients. */
  emitCellJob(job: CellDetectionJob): void;
  /** Push a cell-imaging (specimens / wire map) job-state change. */
  emitImagingJob(job: CellImagingJob): void;
  /** A die's properties changed (cell library / scale). Sent to every
   *  client, not just the die's subscribers: dies sharing a library draw
   *  each other's cell types, so they all care. */
  emitDieChange(dieId: string): void;
  /** Get current list of online users with their status. */
  getOnlineUsers(): Array<{ userId: string; username: string; dieId: string | null; tool: string | null }>;
  /** Close the server. */
  close(): Promise<void>;
}

/** Per-tab id from `?clientId=…`; used to suppress echo events. Not auth. */
function readClientId(url: string | undefined): string | null {
  if (!url) return null;
  const queryIndex = url.indexOf("?");
  if (queryIndex === -1) return null;
  const value = new URLSearchParams(url.slice(queryIndex)).get("clientId");
  return value && value.length <= 128 ? value : null;
}

export function attachWebSocketBroadcaster(
  httpServer: HttpServer,
  verifyToken: (token: string) => AuthPayload | null,
  authEnabled: boolean,
  options: WebSocketBroadcasterOptions = {}
): AnnotationBroadcaster {
  const wss = new WebSocketServer({ server: httpServer, path: "/api/ws" });
  const subscriptions = new Map<WebSocket, Subscription>();
  /** Ephemeral cursor positions: dieId → clientKey → latest position. */
  const cursors = new Map<string, Map<string, CursorEntry>>();
  const cursorTtlMs = options.cursorTtlMs ?? DEFAULT_CURSOR_TTL_MS;
  const cursorSweepMs = options.cursorSweepMs ?? DEFAULT_CURSOR_SWEEP_MS;
  let nextSocketSeq = 1;

  const cursorSweepTimer = setInterval(sweepExpiredCursors, cursorSweepMs);
  cursorSweepTimer.unref?.();

  wss.on("connection", (socket, request) => {
    const clientId = readClientId(request.url);
    let authPayload: AuthPayload | null = null;

    if (authEnabled) {
      // Auth: extract token from query string
      const url = request.url ?? "";
      const queryIndex = url.indexOf("?");
      if (queryIndex !== -1) {
        const params = new URLSearchParams(url.slice(queryIndex));
        const token = params.get("token");
        if (token) {
          authPayload = verifyToken(token);
        }
      }

      if (!authPayload) {
        socket.close(4001, "Authentication required");
        return;
      }
    } else {
      // Auth disabled (dev/test mode)
      authPayload = { userId: "dev", username: "dev" };
    }

    const sub: Subscription = {
      socket,
      userId: authPayload.userId,
      username: authPayload.username,
      clientId,
      cursorKey: clientId ?? `anon:${nextSocketSeq}`,
      dies: new Set(),
      dieId: null,
      tool: null,
      lastCursorAt: 0
    };
    nextSocketSeq += 1;
    subscriptions.set(socket, sub);

    // Send current users list to the newly connected client
    const onlineUsers = getOnlineUsersList();
    send(socket, { type: "user/list", users: onlineUsers });

    // Broadcast user online to everyone else (skip self) — but only when this
    // is the user's FIRST connection. Presence is keyed by userId on the
    // clients; one user may legitimately hold two sockets (e.g. a stale
    // half-open connection that the server has not noticed is dead yet, plus
    // its reconnect), and a second user/online with a `dieId: null` status
    // would clobber the fresh status the first connection already published.
    if (!hasOtherSubscription(sub.userId, socket)) {
      broadcast({
        type: "user/online",
        userId: sub.userId,
        username: sub.username,
        dieId: null,
        tool: null
      }, socket);
    }

    socket.on("message", (raw) => {
      const text = raw.toString();
      if (text.length > MAX_CLIENT_MESSAGE_CHARS) return;
      let msg: ClientMessage;
      try {
        msg = JSON.parse(text) as ClientMessage;
      } catch {
        return; // ignore malformed
      }
      if (!msg || typeof msg.type !== "string") return;
      switch (msg.type) {
        case "subscribe":
          if (typeof msg.dieId === "string" && msg.dieId.length > 0) {
            const added = !sub.dies.has(msg.dieId);
            sub.dies.add(msg.dieId);
            if (added) sendCursorsForDie(socket, sub, msg.dieId);
          }
          return;
        case "unsubscribe":
          if (typeof msg.dieId === "string") {
            sub.dies.delete(msg.dieId);
            removeCursorForSocket(sub, msg.dieId);
          }
          return;
        case "status":
          sub.dieId = msg.dieId ?? null;
          sub.tool = msg.tool ?? null;
          broadcast({
            type: "user/status",
            userId: sub.userId,
            dieId: sub.dieId,
            tool: sub.tool
          }, socket);
          return;
        case "cursor:move":
          void handleCursorMove(sub, msg);
          return;
        case "cursor:leave":
          if (typeof msg.dieId === "string") removeCursorForSocket(sub, msg.dieId);
          return;
        case "ping":
          send(socket, { type: "pong" });
          return;
      }
    });

    const handleDisconnect = () => {
      // close and error may both fire for one socket; process once.
      if (!subscriptions.delete(socket)) return;
      removeAllCursorsForSocket(sub);
      broadcastOfflineOnce(sub);
    };
    socket.on("close", handleDisconnect);
    socket.on("error", handleDisconnect);
  });

  async function handleCursorMove(
    sub: Subscription,
    msg: { dieId: string; x: number; y: number }
  ): Promise<void> {
    if (typeof msg.dieId !== "string" || msg.dieId.length === 0 || msg.dieId.length > MAX_DIE_ID_CHARS) {
      return;
    }
    if (
      typeof msg.x !== "number" ||
      typeof msg.y !== "number" ||
      !Number.isFinite(msg.x) ||
      !Number.isFinite(msg.y) ||
      Math.abs(msg.x) > MAX_CURSOR_COORD ||
      Math.abs(msg.y) > MAX_CURSOR_COORD
    ) {
      return;
    }
    // Access model: a client may publish a cursor only for a die it is
    // subscribed to, and the die must exist in the active data root.
    if (!sub.dies.has(msg.dieId)) return;
    const now = Date.now();
    if (now - sub.lastCursorAt < CURSOR_MIN_INTERVAL_MS) return;
    sub.lastCursorAt = now;
    if (options.dataRoot) {
      try {
        await readDieRecord(options.dataRoot, msg.dieId);
      } catch {
        return;
      }
      // The socket may have gone away or unsubscribed while the disk read ran.
      if (!subscriptions.has(sub.socket) || !sub.dies.has(msg.dieId)) return;
    }

    const entry: CursorEntry = {
      dieId: msg.dieId,
      clientId: sub.cursorKey,
      userId: sub.userId,
      username: sub.username,
      x: msg.x,
      y: msg.y,
      socket: sub.socket,
      expiresAt: Date.now() + cursorTtlMs
    };
    let dieCursors = cursors.get(msg.dieId);
    if (!dieCursors) {
      dieCursors = new Map();
      cursors.set(msg.dieId, dieCursors);
    }
    dieCursors.set(entry.clientId, entry);
    broadcastCursor(
      entry,
      {
        type: "cursor:move",
        dieId: entry.dieId,
        clientId: entry.clientId,
        userId: entry.userId,
        username: entry.username,
        x: entry.x,
        y: entry.y
      },
      sub.socket
    );
  }

  /** Send currently live cursors of `dieId` to one freshly subscribed socket. */
  function sendCursorsForDie(socket: WebSocket, sub: Subscription, dieId: string) {
    const dieCursors = cursors.get(dieId);
    if (!dieCursors) return;
    const now = Date.now();
    for (const entry of dieCursors.values()) {
      if (entry.expiresAt <= now) continue;
      if (sub.clientId && entry.clientId === sub.clientId) continue;
      send(socket, {
        type: "cursor:move",
        dieId: entry.dieId,
        clientId: entry.clientId,
        userId: entry.userId,
        username: entry.username,
        x: entry.x,
        y: entry.y
      });
    }
  }

  /** Broadcast a cursor update to die subscribers, skipping the origin tab. */
  function broadcastCursor(entry: CursorEntry, msg: ServerMessage, skipSocket: WebSocket | null) {
    for (const sub of subscriptions.values()) {
      if (!sub.dies.has(entry.dieId)) continue;
      if (sub.socket === skipSocket) continue;
      if (entry.clientId === sub.cursorKey) continue;
      send(sub.socket, msg);
    }
  }

  function removeCursorEntry(dieId: string, clientKey: string, socket: WebSocket): CursorEntry | null {
    const dieCursors = cursors.get(dieId);
    if (!dieCursors) return null;
    const entry = dieCursors.get(clientKey);
    if (!entry || entry.socket !== socket) return null;
    dieCursors.delete(clientKey);
    if (dieCursors.size === 0) cursors.delete(dieId);
    return entry;
  }

  function removeCursorForSocket(sub: Subscription, dieId: string) {
    const entry = removeCursorEntry(dieId, sub.cursorKey, sub.socket);
    if (!entry) return;
    broadcastCursor(entry, { type: "cursor:leave", dieId, clientId: entry.clientId }, sub.socket);
  }

  function removeAllCursorsForSocket(sub: Subscription) {
    for (const dieId of [...cursors.keys()]) removeCursorForSocket(sub, dieId);
  }

  function sweepExpiredCursors() {
    const now = Date.now();
    for (const [dieId, dieCursors] of [...cursors.entries()]) {
      for (const [key, entry] of [...dieCursors.entries()]) {
        if (entry.expiresAt > now) continue;
        dieCursors.delete(key);
        broadcastCursor(entry, { type: "cursor:leave", dieId, clientId: entry.clientId }, null);
      }
      if (dieCursors.size === 0) cursors.delete(dieId);
    }
  }

  /** user/offline only when this socket was the user's LAST connection —
   *  other sockets of the same user keep them online. */
  function broadcastOfflineOnce(sub: Subscription) {
    if (hasOtherSubscription(sub.userId, sub.socket)) return;
    broadcast({ type: "user/offline", userId: sub.userId }, null);
  }

  function send(socket: WebSocket, msg: ServerMessage) {
    if (socket.readyState !== socket.OPEN) return;
    try {
      socket.send(JSON.stringify(msg));
    } catch {
      // ignore — closed sockets are cleaned up by the close/error handlers
    }
  }

  /** Is any OTHER socket still subscribed as this user? (excludes `except`) */
  function hasOtherSubscription(userId: string, except: WebSocket): boolean {
    for (const sub of subscriptions.values()) {
      if (sub.userId === userId && sub.socket !== except) return true;
    }
    return false;
  }

  /** Get the current list of online users from subscriptions. Presence is
   *  keyed per USER, not per socket: one user holding two sockets (a stale
   *  half-open connection + its reconnect) must appear once. The freshest
   *  socket wins (Map iteration order = insertion order, so the LAST entry
   *  for a user is the newest connection). */
  function getOnlineUsersList() {
    const byUser = new Map<string, { userId: string; username: string; dieId: string | null; tool: string | null }>();
    for (const sub of subscriptions.values()) {
      byUser.set(sub.userId, { userId: sub.userId, username: sub.username, dieId: sub.dieId, tool: sub.tool });
    }
    return [...byUser.values()];
  }

  /** Broadcast to all sockets, optionally excluding `skip` */
  function broadcast(msg: ServerMessage, skip: WebSocket | null) {
    for (const [socket, _sub] of subscriptions) {
      if (socket === skip) continue;
      send(socket, msg);
    }
  }

  return {
    emitAnnotationChange(dieId, rev, originClientId) {
      for (const sub of subscriptions.values()) {
        if (!sub.dies.has(dieId)) continue;
        // The writer already applied this change optimistically; skip only the
        // exact per-tab id that sent it. Clients without an id (old clients,
        // MCP writes) still receive every event.
        if (originClientId && sub.clientId === originClientId) continue;
        send(sub.socket, { type: "annotations", dieId, rev });
      }
    },
    emitMLJob(job) {
      for (const sub of subscriptions.values()) {
        if (!sub.dies.has(job.dieId)) continue;
        send(sub.socket, { type: "mlJob", dieId: job.dieId, job });
      }
    },
    emitMcpAccess() {
      broadcast({ type: "mcp/access" }, null);
    },
    emitMcpPrompts() {
      broadcast({ type: "mcp/prompts" }, null);
    },
    emitGlobalSettingsChange(rev, originClientId) {
      for (const sub of subscriptions.values()) {
        if (originClientId && sub.clientId === originClientId) continue;
        send(sub.socket, { type: "globalSettings", rev });
      }
    },
    emitUserSettingsChange(userId, rev, originClientId) {
      for (const sub of subscriptions.values()) {
        if (sub.userId !== userId) continue;
        if (originClientId && sub.clientId === originClientId) continue;
        send(sub.socket, { type: "userSettings", userId, rev });
      }
    },
    emitProjectSettingsChange(dieId, rev, originClientId) {
      for (const sub of subscriptions.values()) {
        if (originClientId && sub.clientId === originClientId) continue;
        send(sub.socket, { type: "projectSettings", dieId, rev });
      }
    },
    emitUserProjectSettingsChange(userId, dieId, rev, originClientId) {
      for (const sub of subscriptions.values()) {
        if (sub.userId !== userId) continue;
        if (originClientId && sub.clientId === originClientId) continue;
        send(sub.socket, { type: "userProjectSettings", userId, dieId, rev });
      }
    },
    emitCellJob(job) {
      for (const sub of subscriptions.values()) {
        if (!sub.dies.has(job.dieId)) continue;
        send(sub.socket, { type: "cellJob", dieId: job.dieId, job });
      }
    },
    emitImagingJob(job) {
      for (const sub of subscriptions.values()) {
        if (!sub.dies.has(job.dieId)) continue;
        send(sub.socket, { type: "imagingJob", dieId: job.dieId, job });
      }
    },
    emitDieChange(dieId) {
      for (const sub of subscriptions.values()) send(sub.socket, { type: "die", dieId });
    },
    getOnlineUsers() {
      return getOnlineUsersList();
    },
    async close() {
      clearInterval(cursorSweepTimer);
      cursors.clear();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    }
  };
}
