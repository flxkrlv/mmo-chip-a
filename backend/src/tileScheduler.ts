import { promises as fs, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { ensureTileForRecord } from "./dieImport/importer.js";
import { resolveProjectDirSync } from "./projectLayout.js";
import type { DieRecord } from "./types.js";

// Build the full tile pyramid after import so every area is fast on its first
// visit. Interactive viewport requests retain dedicated worker capacity.
const BACKGROUND_TILE_GENERATION_ENABLED = true;

type TilePriority = "high" | "low";

interface TileTask {
  key: string;
  record: DieRecord;
  z: number;
  x: number;
  y: number;
  priority: TilePriority;
  started: boolean;
  requesterCount: number;
  promise: Promise<string>;
  resolve: (tilePath: string) => void;
  reject: (error: unknown) => void;
  completion: Promise<void>;
}

interface DieProgressState {
  totalTiles: number;
  /**
   * Tiles present on disk: seeded from a directory scan when the state is
   * created, then incremented for every tile rendered afterwards. Counting
   * only this session's work made any lazy viewport render after a restart
   * show the die as "tiling 0%" again although most of it was already built.
   */
  completedTiles: number;
  /** Files actually rendered during this session; excludes the fast cache scan. */
  generatedTiles: number;
  lastLoggedStep: number;
  backgroundQueued: boolean;
  isPaused: boolean;
  /** First real Sharp render timestamp; cache scan time never enters ETA. */
  generationStartedAt: number | null;
  /** Average actual render throughput since generationStartedAt. */
  tilesPerSecond: number | null;
  rateSamples: number;
}

export function createTileScheduler(config: {
  dataRoot: string;
  concurrency: number;
}) {
  const activeTasks = new Map<string, TileTask>();
  const highPriorityQueue: string[] = [];
  const lowPriorityQueue: string[] = [];
  const progressByDie = new Map<string, DieProgressState>();
  const deletedDies = new Set<string>();
  let activeWorkers = 0;
  // A full prebuild should be fast, but it must leave capacity for the UI and
  // avoid saturating CPU/disk while working through thousands of native tiles.
  const maxBackgroundWorkers = Math.max(1, Math.min(2, Math.max(1, config.concurrency - 1)));

  /**
   * Resolve the directory tiles belong to. Records carry their location, so
   * this stays synchronous on the hot tile-serving path. A managed record
   * (or one created before folder projects existed) falls back to the
   * in-dataRoot layout, preserving all previous behaviour.
   */
  function projectDirFor(record: DieRecord): string {
    return resolveProjectDirSync(
      config.dataRoot,
      record.id,
      record.location ?? "managed",
      record.folderPath
    ).dir;
  }

  function ensureProgressState(record: DieRecord) {
    let progress = progressByDie.get(record.id);
    if (!progress) {
      const totalTiles = record.levels.reduce((sum, level) => sum + level.columns * level.rows, 0);
      const onDisk = scanTilesOnDisk(projectDirFor(record), record);
      progress = {
        totalTiles,
        completedTiles: Math.min(totalTiles, onDisk.count),
        generatedTiles: 0,
        lastLoggedStep: -1,
        backgroundQueued: false,
        isPaused: false,
        generationStartedAt: null,
        tilesPerSecond: null,
        rateSamples: 0
      };
      progressByDie.set(record.id, progress);
    }
    return progress;
  }

  async function requestTile(record: DieRecord, z: number, x: number, y: number) {
    if (deletedDies.has(record.id)) {
      throw new Error("Die has been deleted.");
    }

    const projectDir = projectDirFor(record);
    const tilePath = buildTilePath(projectDir, record.tileFormat, z, x, y);
    try {
      // A zero-byte file from an interrupted render must be rebuilt, not served.
      const stat = await fs.stat(tilePath);
      if (stat.size > 0) return tilePath;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
    }

    const task = getOrCreateTask(record, z, x, y, "high");
    task.requesterCount += 1;
    if (!task.started && task.priority !== "high") {
      task.priority = "high";
      highPriorityQueue.push(task.key);
    }
    pumpQueue();
    return task.promise;
  }

  function enqueueBackground(record: DieRecord) {
    if (!BACKGROUND_TILE_GENERATION_ENABLED) {
      return;
    }
    if (deletedDies.has(record.id)) {
      return;
    }

    const progress = ensureProgressState(record);
    if (progress.backgroundQueued) {
      return;
    }

    // Queue only the tiles still missing on disk, so an already-built pyramid
    // costs one directory scan instead of thousands of no-op tasks.
    const onDisk = scanTilesOnDisk(projectDirFor(record), record);
    const missing = progress.totalTiles - onDisk.count;
    if (missing <= 0) {
      return;
    }

    progress.backgroundQueued = true;
    console.log(
      `[tiles:${record.id}] queued background generation for ${missing} missing tiles (${onDisk.count}/${progress.totalTiles} on disk)`
    );

    for (const level of record.levels) {
      const present = onDisk.byLevel.get(level.z);
      for (let y = 0; y < level.rows; y += 1) {
        for (let x = 0; x < level.columns; x += 1) {
          if (present?.has(`${x}_${y}`)) continue;
          getOrCreateTask(record, level.z, x, y, "low");
        }
      }
    }

    pumpQueue();
  }

  function pauseBackground(dieId: string) {
    const progress = progressByDie.get(dieId);
    if (!progress) return null;
    progress.isPaused = true;
    return getProgress(dieId);
  }

  function resumeBackground(record: DieRecord) {
    const progress = ensureProgressState(record);
    progress.isPaused = false;
    enqueueBackground(record);
    pumpQueue();
    return getProgress(record.id);
  }

  function getOrCreateTask(
    record: DieRecord,
    z: number,
    x: number,
    y: number,
    priority: TilePriority
  ) {
    const key = `${record.id}/${z}/${x}/${y}`;
    const existing = activeTasks.get(key);
    if (existing) {
      if (!existing.started && priority === "high" && existing.priority !== "high") {
        existing.priority = "high";
        highPriorityQueue.push(existing.key);
      }
      return existing;
    }

    // Seed progress before the task can run: a tile rendered by this task must
    // be counted by runTask, not already by the disk scan.
    ensureProgressState(record);

    let resolve!: (tilePath: string) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<string>((resolvePromise, rejectPromise) => {
      resolve = resolvePromise;
      reject = rejectPromise;
    });
    const completion = promise.then(
      () => undefined,
      () => undefined
    );

    const task: TileTask = {
      key,
      record,
      z,
      x,
      y,
      priority,
      started: false,
      requesterCount: 0,
      promise,
      resolve,
      reject,
      completion
    };

    activeTasks.set(key, task);
    if (priority === "high") {
      highPriorityQueue.push(key);
    } else {
      lowPriorityQueue.push(key);
    }

    return task;
  }

  function pumpQueue() {
    while (activeWorkers < Math.max(1, config.concurrency)) {
      const task = takeNextTask();
      if (!task) {
        return;
      }
      if (task.priority === "low" && activeBackgroundWorkerCount() >= maxBackgroundWorkers) {
        // Leave the low-priority task queued. A later interactive request will
        // still be admitted immediately through the reserved worker capacity.
        lowPriorityQueue.unshift(task.key);
        return;
      }

      task.started = true;
      activeWorkers += 1;

      void runTask(task).finally(() => {
        activeWorkers -= 1;
        pumpQueue();
      });
    }
  }

  function activeBackgroundWorkerCount(): number {
    let count = 0;
    for (const task of activeTasks.values()) {
      if (task.started && task.priority === "low") count += 1;
    }
    return count;
  }

  function takeNextTask() {
    while (highPriorityQueue.length > 0) {
      const key = highPriorityQueue.shift()!;
      const task = activeTasks.get(key);
      if (!task || task.started || task.priority !== "high") {
        continue;
      }
      return task;
    }

    // Scan each currently queued low-priority task at most once. Paused work is
    // preserved in-place, while runnable work from later projects can proceed.
    const lowQueueLength = lowPriorityQueue.length;
    for (let index = 0; index < lowQueueLength; index += 1) {
      const key = lowPriorityQueue.shift()!;
      const task = activeTasks.get(key);
      if (!task || task.started || task.priority !== "low") {
        continue;
      }
      if (ensureProgressState(task.record).isPaused) {
        lowPriorityQueue.push(key);
        continue;
      }
      return task;
    }

    return null;
  }

  async function runTask(task: TileTask) {
    try {
      const projectDir = projectDirFor(task.record);
      const expectedTilePath = buildTilePath(projectDir, task.record.tileFormat, task.z, task.x, task.y);
      const wasCached = await isTilePresent(expectedTilePath);
      const tilePath = await ensureTileForRecord({
        dataRoot: config.dataRoot,
        record: task.record,
        z: task.z,
        x: task.x,
        y: task.y,
        projectDir
      });

      if (deletedDies.has(task.record.id)) {
        activeTasks.delete(task.key);
        task.reject(new Error("Die has been deleted."));
        return;
      }

      const progress = ensureProgressState(task.record);
      if (!wasCached) {
        progress.completedTiles = Math.min(progress.totalTiles, progress.completedTiles + 1);
        const generatedAt = Date.now();
        if (progress.generationStartedAt === null) {
          progress.generationStartedAt = generatedAt;
        }
        progress.generatedTiles += 1;
        progress.rateSamples += 1;
        const elapsedSeconds = (generatedAt - progress.generationStartedAt) / 1_000;
        if (elapsedSeconds > 0) {
          progress.tilesPerSecond = progress.generatedTiles / elapsedSeconds;
        }
      }
      logLazyCompletion(task, progress);
      logBackgroundProgress(task.record.id, progress);

      activeTasks.delete(task.key);
      task.resolve(tilePath);
    } catch (error) {
      activeTasks.delete(task.key);
      task.reject(error);
    }
  }

  function logLazyCompletion(task: TileTask, progress: DieProgressState) {
    if (task.requesterCount === 0) {
      return;
    }

    console.log(
      `[tiles:${task.record.id}] requested tile ${task.z}/${task.x}/${task.y} ready (${progress.completedTiles}/${progress.totalTiles})`
    );
  }

  function logBackgroundProgress(dieId: string, progress: DieProgressState) {
    const nextStep =
      progress.totalTiles === 0
        ? 10
        : Math.floor((progress.completedTiles / progress.totalTiles) * 10);
    if (
      nextStep <= progress.lastLoggedStep &&
      progress.completedTiles !== progress.totalTiles
    ) {
      return;
    }

    progress.lastLoggedStep = nextStep;
    const percentage =
      progress.totalTiles === 0
        ? 100
        : (progress.completedTiles / progress.totalTiles) * 100;
    console.log(
      `[tiles:${dieId}] background ${percentage.toFixed(1)}% (${progress.completedTiles}/${progress.totalTiles})`
    );
  }

  async function removeDie(dieId: string) {
    deletedDies.add(dieId);
    progressByDie.delete(dieId);

    const pendingCompletions: Promise<void>[] = [];
    for (const task of activeTasks.values()) {
      if (task.record.id !== dieId) {
        continue;
      }

      if (task.started) {
        pendingCompletions.push(task.completion);
        continue;
      }

      activeTasks.delete(task.key);
      task.reject(new Error("Die has been deleted."));
    }

    await Promise.allSettled(pendingCompletions);
  }

  /**
   * Clear the deletion tombstone for a die id that is alive again.
   *
   * `removeDie` records the id in `deletedDies` so in-flight tasks abort —
   * correct for managed projects, whose id never returns. A FOLDER project
   * keeps its id in `project.json`, so deleting then re-opening it through
   * "Open folder" resurrects the very same id: without this the scheduler
   * would keep rejecting its tiles with "Die has been deleted." and the
   * card's thumbnail would 500 forever. Call this whenever a die is
   * (re)registered from a folder — see api/fs.ts.
   */
  function reviveDie(dieId: string) {
    deletedDies.delete(dieId);
    progressByDie.delete(dieId);
  }

  function getProgress(dieId: string) {
    const state = progressByDie.get(dieId);
    if (!state) return null;
    const percentage =
      state.totalTiles === 0 ? 100 : (state.completedTiles / state.totalTiles) * 100;
    const remainingTiles = Math.max(0, state.totalTiles - state.completedTiles);
    const generationElapsedSeconds =
      state.generationStartedAt === null ? 0 : (Date.now() - state.generationStartedAt) / 1_000;
    const currentRate =
      generationElapsedSeconds > 0 && state.generatedTiles > 0
        ? state.generatedTiles / generationElapsedSeconds
        : null;
    // Require a broad real-world sample window. This blocks a short burst of
    // easy/coarse tiles from claiming the whole remaining pyramid is a minute away.
    const hasStableRate =
      state.rateSamples >= 20 &&
      generationElapsedSeconds >= 20 &&
      currentRate !== null &&
      currentRate > 0;
    return {
      totalTiles: state.totalTiles,
      completedTiles: state.completedTiles,
      percentage,
      generatedTiles: state.generatedTiles,
      isPaused: state.isPaused,
      tilesPerSecond: hasStableRate ? currentRate : null,
      etaSeconds:
        remainingTiles === 0
          ? 0
          : !state.isPaused && hasStableRate
          ? remainingTiles / currentRate!
          : null
    };
  }

  return {
    enqueueBackground,
    pauseBackground,
    resumeBackground,
    requestTile,
    removeDie,
    reviveDie,
    getProgress
  };
}

async function isTilePresent(tilePath: string) {
  try {
    // A zero-byte file from an interrupted render must be rebuilt and counted,
    // never treated as a cached tile.
    const stat = await fs.stat(tilePath);
    return stat.size > 0;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/**
 * List the finished base tiles of every level. Only in-range `x_y.<ext>` names
 * count: `.tmp` leftovers of a render killed mid-write are ignored.
 */
function scanTilesOnDisk(projectDir: string, record: DieRecord) {
  const byLevel = new Map<number, Set<string>>();
  let count = 0;
  const pattern = new RegExp(`^(\\d+)_(\\d+)\\.${record.tileFormat}$`);
  for (const level of record.levels) {
    let names: string[];
    try {
      names = readdirSync(path.join(projectDir, "tiles", String(level.z)));
    } catch {
      continue;
    }
    const present = new Set<string>();
    for (const name of names) {
      const match = pattern.exec(name);
      if (!match) continue;
      const x = Number(match[1]);
      const y = Number(match[2]);
      if (x >= level.columns || y >= level.rows) continue;
      // A killed render can leave a zero-byte file with a valid name. Serving
      // it would produce a broken image, so do not count it as finished.
      try {
        if (statSync(path.join(projectDir, "tiles", String(level.z), name)).size <= 0) continue;
      } catch {
        continue;
      }
      present.add(`${x}_${y}`);
    }
    byLevel.set(level.z, present);
    count += present.size;
  }
  return { count, byLevel };
}

function buildTilePath(projectDir: string, tileFormat: string, z: number, x: number, y: number) {
  return path.join(projectDir, "tiles", String(z), `${x}_${y}.${tileFormat}`);
}
