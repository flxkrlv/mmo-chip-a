/**
 * store.ts — framework-independent operating-point and DC Setup store.
 *
 * Lifecycle is independent of React page mounting: snapshots survive tab
 * switches, and are persisted per project/die/scope in storage (not global
 * preferences). Only electrical fingerprints determine freshness; layout and
 * view state never invalidate a result.
 */

import {
  checkSnapshotFreshness,
  type FreshnessResult,
} from "./fingerprints";
import type {
  DcOperatingPointSnapshot,
  DcSetupConfig,
  OperatingPointFingerprints,
  OperatingPointScope,
  OperatingPointStoreKey,
} from "./types";

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
  /** Optional enumeration support (browser `localStorage` implements these). */
  readonly length?: number;
  key?(index: number): string | null;
}

export class MemoryStorage implements KeyValueStorage {
  private readonly map = new Map<string, string>();

  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }

  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
  }

  keys(): string[] {
    return [...this.map.keys()];
  }
}

function resolveDefaultStorage(): KeyValueStorage | null {
  try {
    const g = globalThis as unknown as { localStorage?: KeyValueStorage };
    const ls = g.localStorage;
    if (ls && typeof ls.getItem === "function" && typeof ls.setItem === "function") return ls;
  } catch {
    // Accessing localStorage can throw in privacy mode / Node.
  }
  return null;
}

function encodePart(part: string): string {
  return encodeURIComponent(String(part ?? ""));
}

function scopePart(scope: OperatingPointScope): string {
  const base = `${encodePart(scope.kind)}:${encodePart(scope.name)}`;
  return scope.instancePath ? `${base}:${encodePart(scope.instancePath)}` : base;
}

export function snapshotStorageKey(key: OperatingPointStoreKey): string {
  return `mmo-chip-op:snapshot:${encodePart(key.projectId)}:${encodePart(key.dieId)}:${scopePart(key.scope)}`;
}

export function dcSetupStorageKey(key: OperatingPointStoreKey): string {
  return `mmo-chip-dc-setup:${encodePart(key.projectId)}:${encodePart(key.dieId)}:${scopePart(key.scope)}`;
}

export function snapshotKeyOf(snapshot: Pick<DcOperatingPointSnapshot, "projectId" | "dieId" | "scope">): OperatingPointStoreKey {
  return { projectId: snapshot.projectId, dieId: snapshot.dieId, scope: snapshot.scope };
}

export interface SnapshotLookupResult {
  snapshot?: DcOperatingPointSnapshot;
  fresh: boolean;
  staleReasons: string[];
}

export interface DcOperatingPointStoreOptions {
  /** Injectable storage for tests; `null` disables persistence. */
  storage?: KeyValueStorage | null;
  now?: () => Date | number | string;
  createId?: () => string;
}

function isValidSnapshot(value: unknown): value is DcOperatingPointSnapshot {
  if (!value || typeof value !== "object") return false;
  const s = value as Partial<DcOperatingPointSnapshot>;
  if (typeof s.id !== "string" || typeof s.projectId !== "string" || typeof s.dieId !== "string") return false;
  if (!s.scope || typeof s.scope !== "object" || typeof s.scope.kind !== "string" || typeof s.scope.name !== "string") return false;
  if (s.status !== "valid" && s.status !== "partial" && s.status !== "invalid" && s.status !== "stale" && s.status !== "failed") return false;
  if (!s.nodeVoltages || typeof s.nodeVoltages !== "object") return false;
  if (typeof s.netlistFingerprint !== "string" || typeof s.modelsFingerprint !== "string" || typeof s.excitationFingerprint !== "string") return false;
  if (!s.diagnostics || typeof s.diagnostics !== "object") return false;
  return true;
}

function isValidConfig(value: unknown): value is DcSetupConfig {
  if (!value || typeof value !== "object") return false;
  const c = value as Partial<DcSetupConfig>;
  if (c.mode !== "dcSetup" && c.mode !== "customTestbench") return false;
  if (!Array.isArray(c.excitations)) return false;
  return true;
}

function defaultCreateId(): string {
  const c = (globalThis as unknown as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return `op-${c.randomUUID()}`;
  return `op-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export class DcOperatingPointStore {
  private readonly fixedStorage: KeyValueStorage | null | undefined;
  private readonly now: () => Date | number | string;
  private readonly createId: () => string;
  private readonly snapshots = new Map<string, DcOperatingPointSnapshot>();
  private readonly configs = new Map<string, DcSetupConfig>();
  private readonly listeners = new Set<() => void>();
  private version = 0;

  constructor(options: DcOperatingPointStoreOptions = {}) {
    this.fixedStorage = options.storage;
    this.now = options.now ?? (() => new Date());
    this.createId = options.createId ?? defaultCreateId;
  }

  private storage(): KeyValueStorage | null {
    return this.fixedStorage !== undefined ? this.fixedStorage : resolveDefaultStorage();
  }

  private nowIso(): string {
    const value = this.now();
    if (value instanceof Date) return value.toISOString();
    if (typeof value === "number") return new Date(value).toISOString();
    return String(value);
  }

  /** Current change version, suitable for `useSyncExternalStore`. */
  getVersion(): number {
    return this.version;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private notify(): void {
    this.version += 1;
    for (const listener of [...this.listeners]) {
      try { listener(); } catch { /* listener errors must not break the store */ }
    }
  }

  // ── snapshots ──────────────────────────────────────────────────

  getSnapshot(key: OperatingPointStoreKey): DcOperatingPointSnapshot | undefined {
    const storageKey = snapshotStorageKey(key);
    const cached = this.snapshots.get(storageKey);
    if (cached) return cached;
    const storage = this.storage();
    if (!storage) return undefined;
    let raw: string | null = null;
    try { raw = storage.getItem(storageKey); } catch { raw = null; }
    if (!raw) return undefined;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!isValidSnapshot(parsed)) return undefined;
      this.snapshots.set(storageKey, parsed);
      return parsed;
    } catch {
      return undefined;
    }
  }

  getSnapshotForScope(
    projectId: string,
    dieId: string,
    scope: OperatingPointScope,
  ): DcOperatingPointSnapshot | undefined {
    return this.getSnapshot({ projectId, dieId, scope });
  }

  /**
   * Look up a snapshot and check it against current electrical fingerprints.
   * A stale snapshot is returned with `status: "stale"` and explicit reasons;
   * it is never silently applied as if fresh and the persisted record is not
   * mutated on read.
   */
  getSnapshotForCurrent(
    key: OperatingPointStoreKey,
    current: OperatingPointFingerprints,
  ): SnapshotLookupResult {
    const snapshot = this.getSnapshot(key);
    if (!snapshot) return { fresh: false, staleReasons: [] };
    const freshness: FreshnessResult = checkSnapshotFreshness(snapshot, current);
    if (freshness.fresh) {
      return { snapshot, fresh: true, staleReasons: [] };
    }
    const stale: DcOperatingPointSnapshot = {
      ...snapshot,
      status: "stale",
      diagnostics: {
        ...snapshot.diagnostics,
        messages: [
          ...(snapshot.diagnostics?.messages ?? []),
          {
            code: "stale_snapshot",
            severity: "warning",
            message: `Operating point is outdated: ${freshness.staleReasons.join(", ")}.`,
          },
        ],
      },
    };
    return { snapshot: stale, fresh: false, staleReasons: freshness.staleReasons };
  }

  setSnapshot(snapshot: DcOperatingPointSnapshot): DcOperatingPointSnapshot {
    const storageKey = snapshotStorageKey(snapshotKeyOf(snapshot));
    this.snapshots.set(storageKey, snapshot);
    const storage = this.storage();
    if (storage) {
      try { storage.setItem(storageKey, JSON.stringify(snapshot)); } catch { /* quota / unavailable */ }
    }
    this.notify();
    return snapshot;
  }

  removeSnapshot(key: OperatingPointStoreKey): void {
    const storageKey = snapshotStorageKey(key);
    this.snapshots.delete(storageKey);
    const storage = this.storage();
    if (storage?.removeItem) {
      try { storage.removeItem(storageKey); } catch { /* ignore */ }
    }
    this.notify();
  }

  /** Snapshot keys currently cached in memory (for diagnostics/tests). */
  cachedSnapshotKeys(): string[] {
    return [...this.snapshots.keys()];
  }

  /**
   * Enumerate every snapshot stored for one project/die (all scopes). Used to
   * diagnose an operating point that belongs to another block without guessing.
   */
  listSnapshotsForDie(projectId: string, dieId: string): DcOperatingPointSnapshot[] {
    const byKey = new Map<string, DcOperatingPointSnapshot>();
    const prefix = `mmo-chip-op:snapshot:${encodePart(projectId)}:${encodePart(dieId)}:`;
    for (const [key, snapshot] of this.snapshots) {
      if (key.startsWith(prefix)) byKey.set(key, snapshot);
    }
    const storage = this.storage();
    if (storage && typeof storage.key === "function" && typeof storage.length === "number") {
      for (let i = 0; i < storage.length; i += 1) {
        let key: string | null = null;
        try { key = storage.key(i); } catch { key = null; }
        if (!key || !key.startsWith(prefix) || byKey.has(key)) continue;
        let raw: string | null = null;
        try { raw = storage.getItem(key); } catch { raw = null; }
        if (!raw) continue;
        try {
          const parsed: unknown = JSON.parse(raw);
          if (isValidSnapshot(parsed)) {
            byKey.set(key, parsed);
            this.snapshots.set(key, parsed);
          }
        } catch { /* ignore corrupted entries */ }
      }
    }
    return [...byKey.values()];
  }

  // ── DC Setup configuration ────────────────────────────────────

  getDcSetupConfig(key: OperatingPointStoreKey): DcSetupConfig | undefined {
    const storageKey = dcSetupStorageKey(key);
    const cached = this.configs.get(storageKey);
    if (cached) return cached;
    const storage = this.storage();
    if (!storage) return undefined;
    let raw: string | null = null;
    try { raw = storage.getItem(storageKey); } catch { raw = null; }
    if (!raw) return undefined;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!isValidConfig(parsed)) return undefined;
      this.configs.set(storageKey, parsed);
      return parsed;
    } catch {
      return undefined;
    }
  }

  getDcSetupConfigForScope(
    projectId: string,
    dieId: string,
    scope: OperatingPointScope,
  ): DcSetupConfig | undefined {
    return this.getDcSetupConfig({ projectId, dieId, scope });
  }

  setDcSetupConfig(key: OperatingPointStoreKey, config: DcSetupConfig): DcSetupConfig {
    const storageKey = dcSetupStorageKey(key);
    this.configs.set(storageKey, config);
    const storage = this.storage();
    if (storage) {
      try { storage.setItem(storageKey, JSON.stringify(config)); } catch { /* quota / unavailable */ }
    }
    this.notify();
    return config;
  }

  removeDcSetupConfig(key: OperatingPointStoreKey): void {
    const storageKey = dcSetupStorageKey(key);
    this.configs.delete(storageKey);
    const storage = this.storage();
    if (storage?.removeItem) {
      try { storage.removeItem(storageKey); } catch { /* ignore */ }
    }
    this.notify();
  }

  /**
   * Remove snapshots/configs for one die/scope (storage keys are persistent,
   * so removal is explicit; no destructive bulk operations happen implicitly).
   */
  clearScope(key: OperatingPointStoreKey): void {
    this.removeSnapshot(key);
    this.removeDcSetupConfig(key);
  }

  /** Current timestamp / id helpers for runner-created snapshots. */
  createSnapshotId(): string {
    return this.createId();
  }

  currentTimestamp(): string {
    return this.nowIso();
  }
}

/** Module-level singleton: survives SpiceSimulationPage unmount/tab switches. */
export const operatingPointStore = new DcOperatingPointStore();

export function createDcSetupConfig(mode: DcSetupConfig["mode"] = "dcSetup"): DcSetupConfig {
  return { mode, excitations: [] };
}
