import { beforeEach, expect, test } from "vitest";
import {
  __resetRemoteCursorsForTests,
  clearRemoteCursorsForDie,
  ingestRemoteCursor,
  useRemoteCursors
} from "./remoteCursors";
import { REMOTE_CURSOR_TTL_MS } from "../lib/remoteCursors";

beforeEach(() => {
  __resetRemoteCursorsForTests();
});

test("ingestRemoteCursor upserts by clientId and leave removes it", () => {
  ingestRemoteCursor(
    "d1",
    {
      type: "cursor:move",
      dieId: "d1",
      clientId: "c1",
      userId: "u1",
      username: "alice",
      x: 10,
      y: 20
    },
    1000
  );
  ingestRemoteCursor(
    "d1",
    {
      type: "cursor:move",
      dieId: "d1",
      clientId: "c2",
      userId: "u2",
      username: "bob",
      x: 30,
      y: 40
    },
    1000
  );
  expect(Object.keys(useRemoteCursors.getState().byDie.d1).sort()).toEqual(["c1", "c2"]);

  ingestRemoteCursor(
    "d1",
    {
      type: "cursor:move",
      dieId: "d1",
      clientId: "c1",
      userId: "u1",
      username: "alice",
      x: 11,
      y: 21
    },
    1100
  );
  expect(useRemoteCursors.getState().byDie.d1.c1).toMatchObject({ x: 11, y: 21, updatedAt: 1100 });

  ingestRemoteCursor("d1", { type: "cursor:leave", dieId: "d1", clientId: "c1" });
  expect(useRemoteCursors.getState().byDie.d1).toEqual({
    c2: { clientId: "c2", userId: "u2", username: "bob", x: 30, y: 40, updatedAt: 1000 }
  });

  ingestRemoteCursor("d1", { type: "cursor:leave", dieId: "d1", clientId: "c2" });
  expect(useRemoteCursors.getState().byDie).toEqual({});
});

test("cursors are isolated per die and mismatched or invalid messages are ignored", () => {
  ingestRemoteCursor(
    "d1",
    {
      type: "cursor:move",
      dieId: "d2",
      clientId: "c1",
      userId: "u1",
      username: "alice",
      x: 1,
      y: 2
    },
    1000
  );
  expect(useRemoteCursors.getState().byDie).toEqual({});

  for (const bad of [
    { type: "cursor:move", dieId: "d1", clientId: "", userId: "u1", username: "a", x: 1, y: 2 },
    { type: "cursor:move", dieId: "d1", clientId: "c1", userId: "u1", username: "a", x: Number.NaN, y: 2 },
    { type: "cursor:move", dieId: "d1", clientId: "c1", userId: "u1", username: "a", x: 1, y: Number.POSITIVE_INFINITY }
  ]) {
    ingestRemoteCursor("d1", bad as Parameters<typeof ingestRemoteCursor>[1], 1000);
  }
  expect(useRemoteCursors.getState().byDie).toEqual({});

  ingestRemoteCursor(
    "d1",
    { type: "cursor:move", dieId: "d1", clientId: "c1", userId: "u1", username: "a", x: 1, y: 2 },
    1000
  );
  ingestRemoteCursor(
    "d2",
    { type: "cursor:move", dieId: "d2", clientId: "c2", userId: "u2", username: "b", x: 3, y: 4 },
    1000
  );
  expect(Object.keys(useRemoteCursors.getState().byDie)).toEqual(["d1", "d2"]);

  clearRemoteCursorsForDie("d1");
  expect(Object.keys(useRemoteCursors.getState().byDie)).toEqual(["d2"]);

  useRemoteCursors.getState().clearAll();
  expect(useRemoteCursors.getState().byDie).toEqual({});
});

test("pruneExpired drops cursors at the TTL boundary and keeps fresh ones", () => {
  ingestRemoteCursor(
    "d1",
    { type: "cursor:move", dieId: "d1", clientId: "old", userId: "u1", username: "a", x: 1, y: 2 },
    1000
  );
  ingestRemoteCursor(
    "d1",
    { type: "cursor:move", dieId: "d1", clientId: "fresh", userId: "u2", username: "b", x: 3, y: 4 },
    4000
  );

  useRemoteCursors.getState().pruneExpired(1000 + REMOTE_CURSOR_TTL_MS - 1);
  expect(Object.keys(useRemoteCursors.getState().byDie.d1).sort()).toEqual(["fresh", "old"]);

  useRemoteCursors.getState().pruneExpired(1000 + REMOTE_CURSOR_TTL_MS);
  expect(Object.keys(useRemoteCursors.getState().byDie.d1)).toEqual(["fresh"]);

  useRemoteCursors.getState().pruneExpired(4000 + REMOTE_CURSOR_TTL_MS + 1);
  expect(useRemoteCursors.getState().byDie).toEqual({});
});
