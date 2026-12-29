import { describe, expect, test, vi } from "vitest";
import {
  beginOperatingPointRun,
  isOperatingPointRunActive,
  operatingPointRunKey,
  operatingPointRunsVersion,
  subscribeOperatingPointRuns,
} from "./runs";

const scope = { kind: "subcircuit" as const, name: "bandgap" };

describe("operatingPointRunKey", () => {
  test("keys include project, die, scope kind, name and instance path", () => {
    const base = operatingPointRunKey({ projectId: "p1", dieId: "d1", scope });
    expect(operatingPointRunKey({ projectId: "p1", dieId: "d1", scope })).toBe(base);
    expect(operatingPointRunKey({ projectId: "p2", dieId: "d1", scope })).not.toBe(base);
    expect(operatingPointRunKey({ projectId: "p1", dieId: "d2", scope })).not.toBe(base);
    expect(operatingPointRunKey({
      projectId: "p1",
      dieId: "d1",
      scope: { ...scope, kind: "full" },
    })).not.toBe(base);
    expect(operatingPointRunKey({
      projectId: "p1",
      dieId: "d1",
      scope: { ...scope, name: "amp" },
    })).not.toBe(base);
    expect(operatingPointRunKey({
      projectId: "p1",
      dieId: "d1",
      scope: { ...scope, instancePath: "x1" },
    })).not.toBe(base);
  });

  test("components cannot collide through delimiters", () => {
    expect(operatingPointRunKey({
      projectId: "a:b",
      dieId: "c",
      scope,
    })).not.toBe(operatingPointRunKey({
      projectId: "a",
      dieId: "b:c",
      scope,
    }));
  });
});

describe("in-flight run registry", () => {
  test("begin/finish toggles active state and notifies subscribers", () => {
    const key = operatingPointRunKey({ projectId: "run-test", dieId: "d1", scope });
    const listener = vi.fn();
    const unsubscribe = subscribeOperatingPointRuns(listener);
    try {
      expect(isOperatingPointRunActive(key)).toBe(false);
      const before = operatingPointRunsVersion();
      const finish = beginOperatingPointRun(key);
      expect(isOperatingPointRunActive(key)).toBe(true);
      expect(operatingPointRunsVersion()).toBeGreaterThan(before);
      expect(listener).toHaveBeenCalled();

      // finish is idempotent
      const callsBefore = listener.mock.calls.length;
      finish();
      expect(isOperatingPointRunActive(key)).toBe(false);
      finish();
      expect(operatingPointRunsVersion()).toBe(before + 2);
      expect(listener.mock.calls.length).toBeGreaterThan(callsBefore);
    } finally {
      unsubscribe();
    }
  });

  test("overlapping runs on the same key remain active until all finish", () => {
    const key = operatingPointRunKey({ projectId: "run-overlap", dieId: "d1", scope });
    const first = beginOperatingPointRun(key);
    const second = beginOperatingPointRun(key);
    first();
    expect(isOperatingPointRunActive(key)).toBe(true);
    second();
    expect(isOperatingPointRunActive(key)).toBe(false);
  });

  test("keys for different scopes are independent", () => {
    const a = operatingPointRunKey({ projectId: "run-scopes", dieId: "d1", scope });
    const b = operatingPointRunKey({
      projectId: "run-scopes",
      dieId: "d1",
      scope: { kind: "full", name: "chip" },
    });
    const finishA = beginOperatingPointRun(a);
    expect(isOperatingPointRunActive(a)).toBe(true);
    expect(isOperatingPointRunActive(b)).toBe(false);
    finishA();
    expect(isOperatingPointRunActive(a)).toBe(false);
  });

  test("unsubscribe stops notifications", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeOperatingPointRuns(listener);
    unsubscribe();
    const key = operatingPointRunKey({ projectId: "run-unsub", dieId: "d1", scope });
    const finish = beginOperatingPointRun(key);
    finish();
    expect(listener).not.toHaveBeenCalled();
  });

  test("listener exceptions do not break the registry", () => {
    const key = operatingPointRunKey({ projectId: "run-throw", dieId: "d1", scope });
    const unsubscribe = subscribeOperatingPointRuns(() => {
      throw new Error("listener failure");
    });
    try {
      const finish = beginOperatingPointRun(key);
      expect(isOperatingPointRunActive(key)).toBe(true);
      finish();
      expect(isOperatingPointRunActive(key)).toBe(false);
    } finally {
      unsubscribe();
    }
  });
});
