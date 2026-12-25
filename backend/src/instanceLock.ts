/**
 * Single-backend guard for one writable data root.
 *
 * Both desktop shells (Electron and Tauri) run this same Node backend, and
 * the Node process is the only thing that knows which SQLite/JSON/tile trees
 * it is about to write. Two backends pointed at one data root can corrupt
 * tile caches and settings revisions, so the first one takes an exclusive
 * lock file; a second one refuses to start with a readable message.
 *
 * The lock is a create-exclusive file holding the owner pid. A crashed
 * process leaves it behind; the next start checks whether the pid is still
 * alive and reclaims the file when it is not. Dead-pid detection is
 * best-effort (pid reuse), which is enough for an accidental double launch.
 */
import fs from "node:fs";
import path from "node:path";

export const INSTANCE_LOCK_NAME = ".instance.lock";

export interface DataRootLock {
  lockPath: string;
  release: () => void;
}

function readOwnerPid(lockPath: string): number {
  try {
    const parsed = JSON.parse(fs.readFileSync(lockPath, "utf8")) as { pid?: unknown };
    const pid = Number(parsed.pid);
    return Number.isInteger(pid) && pid > 0 ? pid : -1;
  } catch {
    return -1;
  }
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function acquireDataRootLock(dataRoot: string): DataRootLock {
  fs.mkdirSync(dataRoot, { recursive: true });
  const lockPath = path.join(dataRoot, INSTANCE_LOCK_NAME);

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(lockPath, "wx");
      try {
        fs.writeSync(fd, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
      } finally {
        fs.closeSync(fd);
      }
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        try {
          if (readOwnerPid(lockPath) === process.pid) fs.unlinkSync(lockPath);
        } catch {
          // Already gone or no longer ours; nothing useful to do on shutdown.
        }
      };
      process.once("exit", release);
      return { lockPath, release };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") {
        throw new Error(`cannot create data-root lock ${lockPath}: ${(error as Error).message}`);
      }
      const holder = readOwnerPid(lockPath);
      if (holder > 0 && isProcessAlive(holder)) {
        throw new Error(
          `data directory is already in use by another backend (pid ${holder}): ${dataRoot}. ` +
            `Close the other mmo-chip window/server or point this one at a different data directory.`
        );
      }
      // Stale lock from a crashed process: remove and retry once.
      try {
        fs.unlinkSync(lockPath);
      } catch {
        // Another process may have reclaimed it concurrently; the retry reports the new owner.
      }
    }
  }
  throw new Error(`could not acquire data-root lock: ${lockPath}`);
}
