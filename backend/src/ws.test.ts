import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { createServer, type Server } from "node:http";
import os from "node:os";
import path from "node:path";
import test, { afterEach } from "node:test";
import WebSocket from "ws";
import request from "supertest";
import { createApp } from "./app.js";
import { attachWebSocketBroadcaster } from "./ws.js";
import { ensureDataStore, writeAnnotations, writeDieRecord } from "./store.js";
import type { DieRecord } from "./types.js";

const tempRoots: string[] = [];
const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections?.();
          server.close(() => resolve());
        })
    )
  );
  await Promise.all(tempRoots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

function minimalRecord(id: string): DieRecord {
  const now = new Date().toISOString();
  return {
    id,
    name: "ws-test",
    originalFilename: "die.png",
    originalPath: "",
    width: 64,
    height: 64,
    tileSize: 64,
    tileFormat: "png",
    maxZoomLevel: 0,
    levels: [],
    createdAt: now,
    updatedAt: now
  };
}

interface WsClient {
  socket: WebSocket;
  messages: Array<Record<string, unknown>>;
  close: () => Promise<void>;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function connectClient(port: number, query: string): Promise<WsClient> {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/api/ws${query ? `?${query}` : ""}`);
  const messages: Array<Record<string, unknown>> = [];
  socket.on("message", (raw) => {
    try {
      messages.push(JSON.parse(raw.toString()) as Record<string, unknown>);
    } catch {
      // ignore
    }
  });
  await new Promise<void>((resolve, reject) => {
    socket.once("open", () => resolve());
    socket.once("error", reject);
  });
  return {
    socket,
    messages,
    close: () =>
      new Promise<void>((resolve) => {
        if (socket.readyState === WebSocket.CLOSED) {
          resolve();
          return;
        }
        socket.once("close", () => resolve());
        socket.close();
      })
  };
}

async function subscribe(client: WsClient, dieId: string): Promise<void> {
  client.socket.send(JSON.stringify({ type: "subscribe", dieId }));
  await delay(60);
}

function annotationMessages(client: WsClient, dieId: string) {
  return client.messages.filter((m) => m.type === "annotations" && m.dieId === dieId);
}

function cursorMessages(client: WsClient) {
  return client.messages.filter((m) => m.type === "cursor:move" || m.type === "cursor:leave");
}

async function waitFor(predicate: () => boolean, timeoutMs = 1500): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error("timed out waiting for condition");
    }
    await delay(10);
  }
}

async function createHarness(options: { cursorTtlMs?: number; cursorSweepMs?: number } = {}) {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), "chip-ws-test-"));
  tempRoots.push(dataRoot);
  await ensureDataStore(dataRoot);
  const dieId = "die-ws-1";
  await writeDieRecord(dataRoot, minimalRecord(dieId));
  await writeAnnotations(dataRoot, dieId, {
    version: 2,
    rev: 0,
    nets: [],
    cellTypes: [],
    cells: [],
    grids: []
  });
  const server = createServer();
  const broadcaster = attachWebSocketBroadcaster(server, () => null, false, {
    dataRoot,
    ...options
  });
  server.on("request", createApp({
    dataRoot,
    tileSize: 64,
    limitInputPixels: false,
    tileConcurrency: 1,
    mlSidecarUrl: "",
    mlPredictPad: 0,
    broadcaster
  }));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  servers.push(server);
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return { dataRoot, dieId, port: address.port, broadcaster };
}

test("WS annotation broadcast skips only the exact origin clientId", async () => {
  const { dieId, port, broadcaster } = await createHarness();
  const writer = await connectClient(port, "clientId=tab-a");
  const observer = await connectClient(port, "clientId=tab-b");
  const legacy = await connectClient(port, "");
  const otherDie = await connectClient(port, "clientId=tab-c");
  try {
    await subscribe(writer, dieId);
    await subscribe(observer, dieId);
    await subscribe(legacy, dieId);
    await subscribe(otherDie, "other-die");

    broadcaster.emitAnnotationChange(dieId, 1, "tab-a");
    await delay(120);

    assert.equal(annotationMessages(writer, dieId).length, 0, "origin tab must not receive echo");
    assert.deepEqual(annotationMessages(observer, dieId), [{ type: "annotations", dieId, rev: 1 }]);
    assert.deepEqual(annotationMessages(legacy, dieId), [{ type: "annotations", dieId, rev: 1 }]);
    assert.equal(annotationMessages(otherDie, dieId).length, 0, "other die subscription stays quiet");

    broadcaster.emitAnnotationChange(dieId, 2, null);
    await delay(120);
    assert.deepEqual(annotationMessages(writer, dieId), [{ type: "annotations", dieId, rev: 2 }]);
  } finally {
    await Promise.all([writer.close(), observer.close(), legacy.close(), otherDie.close()]);
  }
});

test("clientId over 128 chars is ignored and receives broadcasts", async () => {
  const { dieId, port, broadcaster } = await createHarness();
  const longId = "x".repeat(129);
  const client = await connectClient(port, `clientId=${longId}`);
  try {
    await subscribe(client, dieId);
    broadcaster.emitAnnotationChange(dieId, 1, longId);
    await delay(120);
    assert.deepEqual(annotationMessages(client, dieId), [{ type: "annotations", dieId, rev: 1 }]);
  } finally {
    await client.close();
  }
});

test("API mutation forwards x-client-id origin and skips only that tab", async () => {
  const { dataRoot, dieId, port, broadcaster } = await createHarness();
  const app = createApp({
    dataRoot,
    tileSize: 64,
    limitInputPixels: false,
    tileConcurrency: 1,
    mlSidecarUrl: "",
    mlPredictPad: 0,
    broadcaster
  });
  const writer = await connectClient(port, "clientId=tab-a");
  const observer = await connectClient(port, "clientId=tab-b");
  try {
    await subscribe(writer, dieId);
    await subscribe(observer, dieId);

    const response = await request(app)
      .put(`/api/dies/${dieId}/rulers/r1`)
      .set("x-client-id", "tab-a")
      .send({ id: "r1", x1: 0, y1: 0, x2: 10, y2: 0 });
    assert.equal(response.status, 200);
    assert.equal(response.body.rev, 2);
    await delay(120);

    assert.equal(annotationMessages(writer, dieId).length, 0);
    assert.deepEqual(annotationMessages(observer, dieId), [{ type: "annotations", dieId, rev: 2 }]);
  } finally {
    await Promise.all([writer.close(), observer.close()]);
  }
});

test("WS cursor broadcast stays on the die and skips origin socket and same clientId", async () => {
  const { dieId, port } = await createHarness();
  const mover = await connectClient(port, "clientId=tab-a");
  const sameClient = await connectClient(port, "clientId=tab-a");
  const observer = await connectClient(port, "clientId=tab-b");
  const legacy = await connectClient(port, "");
  const otherDie = await connectClient(port, "clientId=tab-c");
  try {
    await subscribe(mover, dieId);
    await subscribe(sameClient, dieId);
    await subscribe(observer, dieId);
    await subscribe(legacy, dieId);
    await subscribe(otherDie, "other-die");

    mover.socket.send(JSON.stringify({ type: "cursor:move", dieId, x: 12.5, y: 34.25 }));
    await waitFor(() => cursorMessages(observer).length >= 1);
    await delay(60);

    const expected = {
      type: "cursor:move",
      dieId,
      clientId: "tab-a",
      userId: "dev",
      username: "dev",
      x: 12.5,
      y: 34.25
    };
    assert.deepEqual(cursorMessages(observer), [expected]);
    assert.deepEqual(cursorMessages(legacy), [expected]);
    assert.equal(cursorMessages(mover).length, 0, "origin socket must not receive its own cursor");
    assert.equal(cursorMessages(sameClient).length, 0, "same clientId must not receive echo");
    assert.equal(cursorMessages(otherDie).length, 0, "other die subscribers stay quiet");

    mover.socket.send(JSON.stringify({ type: "cursor:leave", dieId }));
    await waitFor(() => cursorMessages(observer).length >= 2);
    await waitFor(() => cursorMessages(legacy).length >= 2);
    assert.deepEqual(cursorMessages(observer)[1], {
      type: "cursor:leave",
      dieId,
      clientId: "tab-a"
    });
    assert.deepEqual(cursorMessages(legacy)[1], {
      type: "cursor:leave",
      dieId,
      clientId: "tab-a"
    });
    assert.equal(cursorMessages(mover).length, 0);
  } finally {
    await Promise.all([mover.close(), sameClient.close(), observer.close(), legacy.close(), otherDie.close()]);
  }
});

test("WS legacy client without clientId gets an anon cursor id and no self echo", async () => {
  const { dieId, port } = await createHarness();
  const legacy = await connectClient(port, "");
  const observer = await connectClient(port, "clientId=tab-b");
  try {
    await subscribe(legacy, dieId);
    await subscribe(observer, dieId);
    legacy.socket.send(JSON.stringify({ type: "cursor:move", dieId, x: 1, y: 2 }));
    await waitFor(() => cursorMessages(observer).length >= 1);
    await delay(60);
    assert.equal(cursorMessages(legacy).length, 0);
    const received = cursorMessages(observer)[0];
    assert.equal(received.type, "cursor:move");
    assert.match(String(received.clientId), /^anon:\d+$/);
    assert.equal(received.x, 1);
    assert.equal(received.y, 2);
  } finally {
    await Promise.all([legacy.close(), observer.close()]);
  }
});

test("WS cursor rejects non-subscribed, missing die, bad coordinates and oversize frames", async () => {
  const { dieId, port } = await createHarness();
  const sender = await connectClient(port, "clientId=tab-a");
  const observer = await connectClient(port, "clientId=tab-b");
  try {
    await subscribe(sender, dieId);
    await subscribe(observer, dieId);

    // Not subscribed to "missing-die", even though it is absent from disk too.
    sender.socket.send(JSON.stringify({ type: "cursor:move", dieId: "other-die", x: 1, y: 2 }));
    // Subscribed, but the die does not exist in the data root.
    await subscribe(sender, "missing-die");
    sender.socket.send(JSON.stringify({ type: "cursor:move", dieId: "missing-die", x: 1, y: 2 }));
    // Invalid numeric payloads.
    sender.socket.send(JSON.stringify({ type: "cursor:move", dieId, x: "1", y: 2 }));
    sender.socket.send(JSON.stringify({ type: "cursor:move", dieId, x: null, y: 2 }));
    sender.socket.send(JSON.stringify({ type: "cursor:move", dieId, x: 20_000_000, y: 2 }));
    sender.socket.send(JSON.stringify({ type: "cursor:move", dieId, x: 1, y: -20_000_000 }));
    sender.socket.send(JSON.stringify({ type: "cursor:move", dieId: "", x: 1, y: 2 }));
    // Malformed and oversize frames.
    sender.socket.send("{not json");
    sender.socket.send("x".repeat(9000));
    await delay(100);
    assert.equal(cursorMessages(observer).length, 0);

    // Invalid messages do not consume the valid-message interval; wait out the
    // existence-check attempt above, then a valid cursor must arrive.
    await delay(40);
    sender.socket.send(JSON.stringify({ type: "cursor:move", dieId, x: 5, y: 6 }));
    await waitFor(() => cursorMessages(observer).length >= 1);
    await delay(60);
    assert.deepEqual(cursorMessages(observer), [
      {
        type: "cursor:move",
        dieId,
        clientId: "tab-a",
        userId: "dev",
        username: "dev",
        x: 5,
        y: 6
      }
    ]);
  } finally {
    await Promise.all([sender.close(), observer.close()]);
  }
});

test("WS cursor rate is limited to one update per 30 ms", async () => {
  const { dieId, port } = await createHarness();
  const sender = await connectClient(port, "clientId=tab-a");
  const observer = await connectClient(port, "clientId=tab-b");
  try {
    await subscribe(sender, dieId);
    await subscribe(observer, dieId);
    sender.socket.send(JSON.stringify({ type: "cursor:move", dieId, x: 1, y: 1 }));
    sender.socket.send(JSON.stringify({ type: "cursor:move", dieId, x: 2, y: 2 }));
    await waitFor(() => cursorMessages(observer).length >= 1);
    await delay(60);
    assert.equal(cursorMessages(observer).length, 1);
    assert.equal(cursorMessages(observer)[0].x, 1);

    await delay(40);
    sender.socket.send(JSON.stringify({ type: "cursor:move", dieId, x: 3, y: 3 }));
    await waitFor(() => cursorMessages(observer).length >= 2);
    assert.equal(cursorMessages(observer)[1].x, 3);
  } finally {
    await Promise.all([sender.close(), observer.close()]);
  }
});

test("WS cursor is removed on unsubscribe and disconnect", async () => {
  const { dieId, port } = await createHarness();
  const sender = await connectClient(port, "clientId=tab-a");
  const observer = await connectClient(port, "clientId=tab-b");
  try {
    await subscribe(sender, dieId);
    await subscribe(observer, dieId);

    sender.socket.send(JSON.stringify({ type: "cursor:move", dieId, x: 1, y: 2 }));
    await waitFor(() => cursorMessages(observer).length >= 1);

    sender.socket.send(JSON.stringify({ type: "unsubscribe", dieId }));
    await waitFor(() => cursorMessages(observer).length >= 2);
    assert.deepEqual(cursorMessages(observer)[1], {
      type: "cursor:leave",
      dieId,
      clientId: "tab-a"
    });

    await subscribe(sender, dieId);
    await delay(40);
    sender.socket.send(JSON.stringify({ type: "cursor:move", dieId, x: 3, y: 4 }));
    await waitFor(() => cursorMessages(observer).length >= 3);

    await sender.close();
    await waitFor(() => cursorMessages(observer).length >= 4);
    assert.deepEqual(cursorMessages(observer)[3], {
      type: "cursor:leave",
      dieId,
      clientId: "tab-a"
    });
  } finally {
    await Promise.all([sender.close(), observer.close()]);
  }
});

test("WS cursor TTL expiry sweeps cached cursor and broadcasts leave", async () => {
  const { dieId, port } = await createHarness({ cursorTtlMs: 100, cursorSweepMs: 20 });
  const sender = await connectClient(port, "clientId=tab-a");
  const observer = await connectClient(port, "clientId=tab-b");
  try {
    await subscribe(sender, dieId);
    await subscribe(observer, dieId);
    sender.socket.send(JSON.stringify({ type: "cursor:move", dieId, x: 7, y: 8 }));
    await waitFor(() => cursorMessages(observer).length >= 1);
    await waitFor(() => cursorMessages(observer).length >= 2, 2000);
    assert.deepEqual(cursorMessages(observer)[1], {
      type: "cursor:leave",
      dieId,
      clientId: "tab-a"
    });

    const late = await connectClient(port, "clientId=tab-c");
    try {
      await subscribe(late, dieId);
      await delay(40);
      assert.equal(cursorMessages(late).length, 0, "expired cursor must not be sent as snapshot");
    } finally {
      await late.close();
    }
  } finally {
    await Promise.all([sender.close(), observer.close()]);
  }
});

test("WS cursor snapshot is sent to a late subscriber and respects same clientId", async () => {
  const { dieId, port } = await createHarness();
  const sender = await connectClient(port, "clientId=tab-a");
  try {
    await subscribe(sender, dieId);
    sender.socket.send(JSON.stringify({ type: "cursor:move", dieId, x: 10, y: 20 }));
    await delay(80);

    const late = await connectClient(port, "clientId=tab-b");
    const sameTab = await connectClient(port, "clientId=tab-a");
    try {
      await subscribe(late, dieId);
      await subscribe(sameTab, dieId);
      await waitFor(() => cursorMessages(late).length >= 1);
      await delay(60);
      assert.deepEqual(cursorMessages(late), [
        {
          type: "cursor:move",
          dieId,
          clientId: "tab-a",
          userId: "dev",
          username: "dev",
          x: 10,
          y: 20
        }
      ]);
      assert.equal(cursorMessages(sameTab).length, 0, "same clientId should not get its own cached cursor");
    } finally {
      await Promise.all([late.close(), sameTab.close()]);
    }
  } finally {
    await sender.close();
  }
});
