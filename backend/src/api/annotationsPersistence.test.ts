import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { createServer, request as httpRequest, type Server } from "node:http";
import os from "node:os";
import path from "node:path";
import test, { afterEach } from "node:test";
import WebSocket from "ws";
import request from "supertest";
import { createApp } from "../app.js";
import { attachWebSocketBroadcaster } from "../ws.js";
import {
  ensureDataStore,
  readAnnotations,
  writeAnnotations,
  writeDieRecord
} from "../store.js";
import type { DieRecord } from "../types.js";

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
  await Promise.all(
    tempRoots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true }))
  );
});

function minimalRecord(id: string): DieRecord {
  const now = new Date().toISOString();
  return {
    id,
    name: "annotations-test",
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

async function createHarness() {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), "chip-annotations-test-"));
  tempRoots.push(dataRoot);
  await ensureDataStore(dataRoot);
  const dieId = "die-annotations-1";
  await writeDieRecord(dataRoot, minimalRecord(dieId));
  const server = createServer();
  const broadcaster = attachWebSocketBroadcaster(server, () => null, false, { dataRoot });
  server.on(
    "request",
    createApp({
      dataRoot,
      tileSize: 64,
      limitInputPixels: false,
      tileConcurrency: 1,
      mlSidecarUrl: "",
      mlPredictPad: 0,
      broadcaster
    })
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  servers.push(server);
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return { dataRoot, dieId, port: address.port };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function connectClient(port: number, clientId: string) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/api/ws?clientId=${clientId}`);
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
  socket.send(JSON.stringify({ type: "subscribe", dieId: "die-annotations-1" }));
  await delay(60);
  return {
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

test("annotations GET returns rev ETag, Cache-Control and 304 on match", async () => {
  const { dataRoot, dieId } = await createHarness();
  const rev = await writeAnnotations(dataRoot, dieId, {
    version: 2,
    rev: 0,
    nets: [],
    cellTypes: [],
    cells: [],
    grids: []
  });
  assert.equal(rev, 1);
  const server = servers[servers.length - 1];
  const first = await request(server).get(`/api/dies/${dieId}/annotations`);
  assert.equal(first.status, 200);
  assert.equal(first.headers.etag, 'W/"rev-1"');
  assert.equal(first.headers["cache-control"], "no-cache");
  assert.equal(first.body.rev, 1);

  const cached = await request(server)
    .get(`/api/dies/${dieId}/annotations`)
    .set("If-None-Match", 'W/"rev-1"');
  assert.equal(cached.status, 304);
  assert.equal(cached.text, "");
  assert.equal(cached.headers.etag, 'W/"rev-1"');

  const stale = await request(server)
    .get(`/api/dies/${dieId}/annotations`)
    .set("If-None-Match", 'W/"rev-0"');
  assert.equal(stale.status, 200);
  assert.equal(stale.body.rev, 1);

  const updated = await request(server)
    .put(`/api/dies/${dieId}/annotations`)
    .set("x-client-id", "tab-a")
    .send({ ...first.body, grids: [] });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.rev, 2);

  const oldEtag = await request(server)
    .get(`/api/dies/${dieId}/annotations`)
    .set("If-None-Match", 'W/"rev-1"');
  assert.equal(oldEtag.status, 200);
  assert.equal(oldEtag.body.rev, 2);
  assert.equal(oldEtag.headers.etag, 'W/"rev-2"');

  const newEtag = await request(server)
    .get(`/api/dies/${dieId}/annotations`)
    .set("If-None-Match", 'W/"rev-2"');
  assert.equal(newEtag.status, 304);
});

function rawGet(
  port: number,
  urlPath: string,
  headers: Record<string, string> = {}
): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: "127.0.0.1", port, path: urlPath, method: "GET", headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks)
          })
        );
      }
    );
    req.on("error", reject);
    req.end();
  });
}

test("compressed annotations GET keeps weak ETag and 304 without body", async () => {
  const { dataRoot, dieId, port } = await createHarness();
  await writeAnnotations(dataRoot, dieId, {
    version: 2,
    rev: 0,
    nets: [],
    cellTypes: [],
    cells: [],
    grids: [],
    comments: Array.from({ length: 40 }, (_, i) => ({
      id: `c-${i}`,
      x: i,
      y: i,
      text: "a long annotation comment that pushes the body over the threshold"
    }))
  } as never);

  const compressed = await rawGet(port, `/api/dies/${dieId}/annotations`, {
    "Accept-Encoding": "br, gzip"
  });
  assert.equal(compressed.status, 200);
  assert.equal(compressed.headers["content-encoding"], "br");
  assert.equal(compressed.headers.etag, 'W/"rev-1"');
  assert.equal(compressed.headers["cache-control"], "no-cache");
  assert.match(String(compressed.headers.vary), /Accept-Encoding/i);
  assert.equal(Number(compressed.headers["content-length"]), compressed.body.length);
  assert.ok(compressed.body.length > 0);

  const notModified = await rawGet(port, `/api/dies/${dieId}/annotations`, {
    "Accept-Encoding": "gzip",
    "If-None-Match": 'W/"rev-1"'
  });
  assert.equal(notModified.status, 304);
  assert.equal(notModified.body.length, 0);
  assert.equal(notModified.headers.etag, 'W/"rev-1"');
});

test("analog-layers PUT bumps rev under lock and broadcasts to other tabs only", async () => {
  const { dataRoot, dieId, port } = await createHarness();
  const initialRev = await writeAnnotations(dataRoot, dieId, {
    version: 2,
    rev: 0,
    nets: [],
    cellTypes: [],
    cells: [],
    grids: []
  });
  const writer = await connectClient(port, "tab-writer");
  const observer = await connectClient(port, "tab-observer");
  try {
    const layers = {
      metal1: [
        {
          id: "shape-1",
          kind: "rect",
          x: 0,
          y: 0,
          width: 10,
          height: 10
        }
      ]
    };
    const put = await request(`http://127.0.0.1:${port}`)
      .put(`/api/dies/${dieId}/analog-layers`)
      .set("x-client-id", "tab-writer")
      .send(layers);
    assert.equal(put.status, 200, JSON.stringify(put.body));
    assert.equal(put.body.rev, initialRev + 1);

    const stored = await readAnnotations(dataRoot, dieId);
    assert.equal(stored.rev, initialRev + 1);
    assert.deepEqual(stored.analogLayers, layers);

    await delay(120);
    const writerMessages = writer.messages.filter((m) => m.type === "annotations");
    const observerMessages = observer.messages.filter((m) => m.type === "annotations");
    assert.equal(writerMessages.length, 0, "origin tab must not receive echo");
    assert.deepEqual(observerMessages, [
      { type: "annotations", dieId, rev: initialRev + 1 }
    ]);
  } finally {
    await Promise.all([writer.close(), observer.close()]);
  }
});

test("analog-layers PUT on missing die fails without writing or notifying", async () => {
  const { dataRoot, port } = await createHarness();
  const observer = await connectClient(port, "tab-observer");
  try {
    const put = await request(`http://127.0.0.1:${port}`)
      .put("/api/dies/does-not-exist/analog-layers")
      .set("x-client-id", "tab-writer")
      .send({ metal1: [] });
    assert.equal(put.status, 404);
    await delay(120);
    assert.equal(
      observer.messages.filter((m) => m.type === "annotations").length,
      0
    );
    await assert.rejects(() =>
      fs.access(path.join(dataRoot, "dies", "does-not-exist", "annotations.json"))
    );
  } finally {
    await observer.close();
  }
});
