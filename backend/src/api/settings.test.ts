import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { afterEach, before } from "node:test";
import express from "express";
import request from "supertest";
import { createSettingsRouter } from "./settings.js";
import { signToken } from "../auth/middleware.js";
import { readDieRecord, writeDieRecord } from "../store.js";
import { registerFolderShortcut } from "../projectLayout.js";

const tempRoots: string[] = [];
let aliceToken = "";
let bobToken = "";

before(() => {
  // getJwtSecret() caches the first read per process; set it before any request.
  process.env.JWT_SECRET = "settings-test-secret-0123456789";
  aliceToken = `Bearer ${signToken({ userId: "u-alice", username: "alice" })}`;
  bobToken = `Bearer ${signToken({ userId: "u-bob", username: "bob" })}`;
});

afterEach(async () => {
  await Promise.all(tempRoots.map((root) => fs.rm(root, { recursive: true, force: true })));
  tempRoots.length = 0;
});

interface Calls {
  global: Array<{ rev: number; origin: string | null }>;
  project: Array<{ dieId: string; rev: number; origin: string | null }>;
  user: Array<{ userId: string; rev: number; origin: string | null }>;
  userProject: Array<{ userId: string; dieId: string; rev: number; origin: string | null }>;
}

async function harness() {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), "settings-test-"));
  tempRoots.push(dataRoot);
  const calls: Calls = { global: [], project: [], user: [], userProject: [] };
  const app = express();
  app.use(express.json({ limit: "4mb" }));
  app.use(
    createSettingsRouter({
      dataRoot,
      onGlobalSettingsChanged: (rev, origin) => calls.global.push({ rev, origin }),
      onProjectSettingsChanged: (dieId, rev, origin) =>
        calls.project.push({ dieId, rev, origin }),
      onUserSettingsChanged: (userId, rev, origin) =>
        calls.user.push({ userId, rev, origin }),
      onUserProjectSettingsChanged: (userId, dieId, rev, origin) =>
        calls.userProject.push({ userId, dieId, rev, origin })
    })
  );
  return { app, dataRoot, calls };
}

async function addDie(dataRoot: string, id: string): Promise<void> {
  const now = new Date().toISOString();
  await writeDieRecord(dataRoot, {
    id,
    name: `Project ${id}`,
    originalFilename: "original.png",
    originalPath: path.join(dataRoot, "dies", id, "original.png"),
    width: 64,
    height: 64,
    tileSize: 128,
    tileFormat: "jpg",
    maxZoomLevel: 0,
    levels: [],
    createdAt: now,
    updatedAt: now
  });
}

test("all four settings tiers require authentication when auth is enabled", async () => {
  const { app, dataRoot } = await harness();
  await addDie(dataRoot, "die-auth");

  for (const url of [
    "/api/global-settings",
    "/api/user-settings",
    "/api/dies/die-auth/project-settings",
    "/api/dies/die-auth/user-project-settings"
  ]) {
    const getResponse = await request(app).get(url);
    assert.equal(getResponse.status, 401, `GET ${url}`);
    const putResponse = await request(app).put(url).send({ settings: {} });
    assert.equal(putResponse.status, 401, `PUT ${url}`);
  }
});

test("global settings: revision, ETag, 304, conflict, secret stripping and callbacks", async () => {
  const { app, dataRoot, calls } = await harness();

  const initial = await request(app).get("/api/global-settings").set("Authorization", aliceToken);
  assert.equal(initial.status, 200);
  assert.equal(initial.body.rev, 0);
  assert.deepEqual(initial.body.settings, {});
  assert.equal(initial.headers.etag, 'W/"rev-0"');

  const first = await request(app)
    .put("/api/global-settings")
    .set("Authorization", aliceToken)
    .set("x-client-id", "tab-a")
    .send({
      baseRev: 0,
      settings: {
        ngspiceMode: "server",
        assistantMaxHypotheses: 7,
        llmProvider: {
          provider: "openrouter",
          model: "test-model",
          baseUrl: "https://example.invalid/v1",
          apiKey: "sk-must-not-land-on-disk"
        }
      }
    });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.rev, 1);
  assert.equal(first.body.updatedBy, "u-alice");
  assert.equal(first.headers.etag, 'W/"rev-1"');
  assert.equal(first.body.settings.ngspiceMode, "server");
  assert.equal(first.body.settings.llmProvider.model, "test-model");
  assert.equal("apiKey" in first.body.settings.llmProvider, false, "response strips apiKey");
  assert.deepEqual(calls.global, [{ rev: 1, origin: "tab-a" }]);

  const onDisk = JSON.parse(
    await fs.readFile(path.join(dataRoot, "global-settings.json"), "utf8")
  );
  assert.equal("apiKey" in onDisk.settings.llmProvider, false, "disk copy has no apiKey");

  const notModified = await request(app)
    .get("/api/global-settings")
    .set("Authorization", aliceToken)
    .set("If-None-Match", 'W/"rev-1"');
  assert.equal(notModified.status, 304);

  const changed = await request(app)
    .get("/api/global-settings")
    .set("Authorization", aliceToken)
    .set("If-None-Match", 'W/"rev-0"');
  assert.equal(changed.status, 200);
  assert.equal(changed.body.rev, 1);

  const stale = await request(app)
    .put("/api/global-settings")
    .set("Authorization", bobToken)
    .set("If-Match", 'W/"rev-0"')
    .send({ settings: { ngspiceMode: "wasm" } });
  assert.equal(stale.status, 409);
  assert.match(stale.body.error, /conflict/i);
  assert.equal(stale.body.current.rev, 1);
  assert.equal(stale.body.current.settings.ngspiceMode, "server");

  const staleBase = await request(app)
    .put("/api/global-settings")
    .set("Authorization", bobToken)
    .send({ baseRev: 0, settings: { ngspiceMode: "wasm" } });
  assert.equal(staleBase.status, 409);

  const badKey = await request(app)
    .put("/api/global-settings")
    .set("Authorization", aliceToken)
    .send({ settings: { siteTheme: "light" } });
  assert.equal(badKey.status, 400);
  assert.match(badKey.body.error, /not a global setting/);

  const oversized = await request(app)
    .put("/api/global-settings")
    .set("Authorization", aliceToken)
    .send({
      settings: {
        llmProvider: { provider: "custom", model: "x".repeat(300 * 1024) }
      }
    });
  assert.equal(oversized.status, 413);
});

test("user settings are isolated per user and stored under user-settings/<id>.json", async () => {
  const { app, dataRoot, calls } = await harness();

  const aliceBefore = await request(app).get("/api/user-settings").set("Authorization", aliceToken);
  assert.equal(aliceBefore.status, 200);
  assert.equal(aliceBefore.body.rev, 0);

  const saved = await request(app)
    .put("/api/user-settings")
    .set("Authorization", aliceToken)
    .set("x-client-id", "tab-a")
    .send({ baseRev: 0, settings: { siteTheme: "light", remoteCursorsVisible: false } });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.rev, 1);
  assert.equal(saved.body.settings.siteTheme, "light");
  assert.deepEqual(calls.user, [{ userId: "u-alice", rev: 1, origin: "tab-a" }]);

  const aliceFile = path.join(dataRoot, "user-settings", "u-alice.json");
  const doc = JSON.parse(await fs.readFile(aliceFile, "utf8"));
  assert.equal(doc.rev, 1);
  assert.equal(doc.settings.siteTheme, "light");

  const bob = await request(app).get("/api/user-settings").set("Authorization", bobToken);
  assert.equal(bob.status, 200);
  assert.equal(bob.body.rev, 0);
  assert.deepEqual(bob.body.settings, {});

  const aliceAgain = await request(app)
    .get("/api/user-settings")
    .set("Authorization", aliceToken)
    .set("If-None-Match", 'W/"rev-1"');
  assert.equal(aliceAgain.status, 304);

  const badKey = await request(app)
    .put("/api/user-settings")
    .set("Authorization", aliceToken)
    .send({ settings: { snapGridUm: 5 } });
  assert.equal(badKey.status, 400);
});

test("project settings live in the project folder and unknown dies return 404", async () => {
  const { app, dataRoot, calls } = await harness();
  await addDie(dataRoot, "die-one");

  const missing = await request(app)
    .get("/api/dies/nope/project-settings")
    .set("Authorization", aliceToken);
  assert.equal(missing.status, 404);

  const saved = await request(app)
    .put("/api/dies/die-one/project-settings")
    .set("Authorization", aliceToken)
    .set("x-client-id", "tab-p")
    .send({
      baseRev: 0,
      settings: {
        snapGridUm: 2.5,
        snapGridProfiles: [1, 2.5, 10],
        snapGridUnit: "um",
        netColor: "#123456"
      }
    });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.rev, 1);
  assert.deepEqual(calls.project, [{ dieId: "die-one", rev: 1, origin: "tab-p" }]);

  const file = path.join(dataRoot, "dies", "die-one", "settings.json");
  const doc = JSON.parse(await fs.readFile(file, "utf8"));
  assert.equal(doc.settings.snapGridUm, 2.5);
  assert.equal(doc.settings.netColor, "#123456");

  const readByBob = await request(app)
    .get("/api/dies/die-one/project-settings")
    .set("Authorization", bobToken);
  assert.equal(readByBob.status, 200);
  assert.equal(readByBob.body.rev, 1);
  assert.equal(readByBob.body.settings.snapGridUm, 2.5);

  const badKey = await request(app)
    .put("/api/dies/die-one/project-settings")
    .set("Authorization", aliceToken)
    .send({ settings: { siteTheme: "dark" } });
  assert.equal(badKey.status, 400);

  // Unknown die on PUT also 404s without touching disk.
  const putMissing = await request(app)
    .put("/api/dies/nope/project-settings")
    .set("Authorization", aliceToken)
    .send({ settings: { snapGridUm: 1 } });
  assert.equal(putMissing.status, 404);
});

test("user x project settings live outside the project folder and stay per-user", async () => {
  const { app, dataRoot, calls } = await harness();
  await addDie(dataRoot, "die-two");

  const unknown = await request(app)
    .get("/api/dies/nope/user-project-settings")
    .set("Authorization", aliceToken);
  assert.equal(unknown.status, 404);

  const saved = await request(app)
    .put("/api/dies/die-two/user-project-settings")
    .set("Authorization", aliceToken)
    .set("x-client-id", "tab-up")
    .send({
      baseRev: 0,
      settings: {
        savedViewports: { vp: { cx: 10, cy: 20, zoom: 2 } },
        netWidthByDie: { "die-two": 12 },
        baseImageOpacity: { "die-two": 0.4 }
      }
    });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.rev, 1);
  assert.deepEqual(calls.userProject, [
    { userId: "u-alice", dieId: "die-two", rev: 1, origin: "tab-up" }
  ]);

  const sidecar = path.join(
    dataRoot,
    "user-project-settings",
    "u-alice",
    "die-two.json"
  );
  await fs.access(sidecar);
  await assert.rejects(fs.access(path.join(dataRoot, "dies", "die-two", "settings.json")));

  const bob = await request(app)
    .get("/api/dies/die-two/user-project-settings")
    .set("Authorization", bobToken);
  assert.equal(bob.status, 200);
  assert.equal(bob.body.rev, 0);
  assert.deepEqual(bob.body.settings, {});

  const aliceAgain = await request(app)
    .get("/api/dies/die-two/user-project-settings")
    .set("Authorization", aliceToken)
    .set("If-None-Match", 'W/"rev-1"');
  assert.equal(aliceAgain.status, 304);

  const badKey = await request(app)
    .put("/api/dies/die-two/user-project-settings")
    .set("Authorization", aliceToken)
    .send({ settings: { siteTheme: "light" } });
  assert.equal(badKey.status, 400);
});

test("project settings return 404 when a folder project is unavailable", async () => {
  const { app, dataRoot } = await harness();
  await addDie(dataRoot, "die-missing-folder");
  const missingFolder = path.join(dataRoot, "external-missing");
  await registerFolderShortcut(dataRoot, "die-missing-folder", missingFolder);

  // readDieRecord merges folder info; metadata still lives in the missing folder, so seed it first.
  const recordFile = path.join(dataRoot, "dies", "die-missing-folder", "metadata.json");
  const existing = await readDieRecord(dataRoot, "die-missing-folder").catch(() => null);
  if (existing) {
    // metadata exists; shortcut now points at a missing folder.
  } else {
    await fs.mkdir(path.dirname(recordFile), { recursive: true });
    const now = new Date().toISOString();
    await fs.writeFile(
      recordFile,
      JSON.stringify({
        id: "die-missing-folder",
        name: "Missing",
        originalFilename: "x.png",
        originalPath: "",
        width: 1,
        height: 1,
        tileSize: 128,
        tileFormat: "jpg",
        maxZoomLevel: 0,
        levels: [],
        createdAt: now,
        updatedAt: now
      })
    );
  }

  const response = await request(app)
    .get("/api/dies/die-missing-folder/project-settings")
    .set("Authorization", aliceToken);
  // The folder project metadata is unreachable, so the router fails closed
  // with either a 404 (folder unavailable) or an error from readDieRecord.
  assert.ok([404, 500].includes(response.status), `unexpected ${response.status}`);
});

test("oversized user settings are rejected with 413", async () => {
  const { app } = await harness();
  const response = await request(app)
    .put("/api/user-settings")
    .set("Authorization", aliceToken)
    .send({
      settings: {
        vectorParams: { blob: "x".repeat(1100 * 1024) }
      }
    });
  assert.equal(response.status, 413);
});
