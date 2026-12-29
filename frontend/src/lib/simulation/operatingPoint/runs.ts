/**
 * runs.ts — framework-independent registry of in-flight DC operating-point
 * runs, keyed by project/die/scope. Keeps layout settings in sync when a run
 * is started from the Spice Sim workspace.
 */

import type { OperatingPointScope } from "./types";

function part(value: string): string {
  return encodeURIComponent(String(value ?? ""));
}

export function operatingPointRunKey(input: {
  projectId: string;
  dieId: string;
  scope: OperatingPointScope;
}): string {
  const scope = input.scope;
  const path = scope.instancePath ? `:${part(scope.instancePath)}` : "";
  return `${part(input.projectId)}:${part(input.dieId)}:${part(scope.kind)}:${part(scope.name)}${path}`;
}

const active = new Map<string, number>();
const listeners = new Set<() => void>();
let version = 0;

function notify(): void {
  version += 1;
  for (const listener of [...listeners]) {
    try { listener(); } catch { /* listener errors must not break the registry */ }
  }
}

export function beginOperatingPointRun(key: string): () => void {
  active.set(key, (active.get(key) ?? 0) + 1);
  notify();
  let finished = false;
  return () => {
    if (finished) return;
    finished = true;
    const next = (active.get(key) ?? 0) - 1;
    if (next > 0) active.set(key, next);
    else active.delete(key);
    notify();
  };
}

export function isOperatingPointRunActive(key: string): boolean {
  return (active.get(key) ?? 0) > 0;
}

export function subscribeOperatingPointRuns(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function operatingPointRunsVersion(): number {
  return version;
}
