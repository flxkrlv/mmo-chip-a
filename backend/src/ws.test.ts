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

async function createHarness() {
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
  const broadcaster = attachWebSocketBroadcaster(server, () => null, false);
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
