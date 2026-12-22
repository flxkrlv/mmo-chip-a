import { create } from "zustand";
import { REMOTE_CURSOR_TTL_MS } from "../lib/remoteCursors";

export interface RemoteCursor {
  clientId: string;
  userId: string;
  username: string;
  /** World/image coordinates of the pointer (same system as annotations). */
  x: number;
  y: number;
  /** Local receipt timestamp (ms) used for TTL expiry. */
  updatedAt: number;
}

export type RemoteCursorSocketMessage =
  | {
      type: "cursor:move";
      dieId: string;
      clientId: string;
      userId: string;
      username: string;
      x: number;
      y: number;
    }
  | { type: "cursor:leave"; dieId: string; clientId: string };

interface RemoteCursorsState {
  byDie: Record<string, Record<string, RemoteCursor>>;
  upsertCursor: (dieId: string, cursor: RemoteCursor) => void;
  removeCursor: (dieId: string, clientId: string) => void;
  clearDie: (dieId: string) => void;
  clearAll: () => void;
  pruneExpired: (now?: number, ttlMs?: number) => void;
}

export const useRemoteCursors = create<RemoteCursorsState>()((set) => ({
  byDie: {},

  upsertCursor(dieId, cursor) {
    set((state) => {
      const die = state.byDie[dieId] ?? {};
      return {
        byDie: {
          ...state.byDie,
          [dieId]: { ...die, [cursor.clientId]: cursor }
        }
      };
    });
  },

  removeCursor(dieId, clientId) {
    set((state) => {
      const die = state.byDie[dieId];
      if (!die || !(clientId in die)) return state;
      const nextDie = { ...die };
      delete nextDie[clientId];
      const nextByDie = { ...state.byDie };
      if (Object.keys(nextDie).length === 0) delete nextByDie[dieId];
      else nextByDie[dieId] = nextDie;
      return { byDie: nextByDie };
    });
  },

  clearDie(dieId) {
    set((state) => {
      if (!(dieId in state.byDie)) return state;
      const nextByDie = { ...state.byDie };
      delete nextByDie[dieId];
      return { byDie: nextByDie };
    });
  },

  clearAll() {
    set((state) => (Object.keys(state.byDie).length === 0 ? state : { byDie: {} }));
  },

  pruneExpired(now = Date.now(), ttlMs = REMOTE_CURSOR_TTL_MS) {
    set((state) => {
      const cutoff = now - ttlMs;
      let changed = false;
      const nextByDie: Record<string, Record<string, RemoteCursor>> = {};
      for (const [dieId, die] of Object.entries(state.byDie)) {
        const kept: Record<string, RemoteCursor> = {};
        for (const [clientId, cursor] of Object.entries(die)) {
          if (cursor.updatedAt > cutoff) kept[clientId] = cursor;
          else changed = true;
        }
        if (Object.keys(kept).length > 0) nextByDie[dieId] = kept;
      }
      return changed ? { byDie: nextByDie } : state;
    });
  }
}));

/** Ingest one cursor message received on `dieId`'s subscription. */
export function ingestRemoteCursor(
  dieId: string,
  msg: RemoteCursorSocketMessage,
  now = Date.now()
): void {
  if (msg.dieId !== dieId) return;
  if (msg.type === "cursor:leave") {
    if (typeof msg.clientId === "string") useRemoteCursors.getState().removeCursor(dieId, msg.clientId);
    return;
  }
  if (msg.type !== "cursor:move") return;
  if (
    typeof msg.clientId !== "string" ||
    msg.clientId.length === 0 ||
    typeof msg.userId !== "string" ||
    typeof msg.username !== "string" ||
    typeof msg.x !== "number" ||
    typeof msg.y !== "number" ||
    !Number.isFinite(msg.x) ||
    !Number.isFinite(msg.y)
  ) {
    return;
  }
  useRemoteCursors.getState().upsertCursor(dieId, {
    clientId: msg.clientId,
    userId: msg.userId,
    username: msg.username.slice(0, 64),
    x: msg.x,
    y: msg.y,
    updatedAt: now
  });
}

export function clearRemoteCursorsForDie(dieId: string): void {
  useRemoteCursors.getState().clearDie(dieId);
}

export function __resetRemoteCursorsForTests(): void {
  useRemoteCursors.setState({ byDie: {} });
}
