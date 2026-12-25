import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { acquireDataRootLock, INSTANCE_LOCK_NAME } from "./instanceLock.js";

test("data-root lock is exclusive until released", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mmochip-lock-"));
  try {
    const lock = acquireDataRootLock(root);
    const lockPath = path.join(root, INSTANCE_LOCK_NAME);
    const raw = JSON.parse(await fs.readFile(lockPath, "utf8")) as { pid: number };
    assert.equal(raw.pid, process.pid);

    assert.throws(
      () => acquireDataRootLock(root),
      /already in use by another backend/
    );

    lock.release();
    await assert.rejects(fs.access(lockPath));
    const again = acquireDataRootLock(root);
    again.release();
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("stale lock from a dead pid is reclaimed", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mmochip-lock-"));
  try {
    const lockPath = path.join(root, INSTANCE_LOCK_NAME);
    // PID 2^22-ish is above common process tables but still portable; use a pid
    // guaranteed not alive by spawning and waiting for a short-lived child.
    const { spawnSync } = await import("node:child_process");
    const dead = spawnSync(process.execPath, ["-e", "process.exit(0)"]);
    assert.ok(dead.pid && dead.pid > 0);
    await fs.writeFile(lockPath, JSON.stringify({ pid: dead.pid }));
    const lock = acquireDataRootLock(root);
    const raw = JSON.parse(await fs.readFile(lockPath, "utf8")) as { pid: number };
    assert.equal(raw.pid, process.pid);
    lock.release();
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
