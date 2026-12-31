import { describe, expect, test } from "vitest";
import type { DeviceOperatingPoint } from "netlistdraw";
import { resolveRegionNotice, type ResolveRegionNoticeInput } from "./regionNotice";

type Resolution = ResolveRegionNoticeInput["resolution"];

const point = (scope: string): DeviceOperatingPoint => ({
  scope,
  deviceKey: "M1",
} as DeviceOperatingPoint);

const base = (overrides: Partial<Resolution> = {}): Resolution => ({
  status: "disabled",
  configured: true,
  config: { id: "cfg" } as unknown as Resolution["config"],
  snapshot: undefined,
  snapshotFresh: false,
  running: false,
  deckResult: { valid: true } as Resolution["deckResult"],
  regionPoints: undefined,
  staleReasons: [],
  ...overrides,
});

const resolve = (
  resolution: Resolution,
  options: { enabled?: boolean; scope?: string } = {},
) => resolveRegionNotice({
  enabled: options.enabled ?? true,
  resolution,
  scope: options.scope ?? "scope-a",
});

describe("resolveRegionNotice", () => {
  test("returns null when both toggles are off", () => {
    expect(resolve(base(), { enabled: false })).toBeNull();
  });

  test("returns null when a fresh point matches the exact scope", () => {
    const value = resolve(base({
      status: "disabled",
      snapshot: {} as Resolution["snapshot"],
      snapshotFresh: true,
      regionPoints: [point("scope-a")],
    }));
    expect(value).toBeNull();
  });

  test("does not treat another scope's points as current data", () => {
    const value = resolve(base({
      status: "disabled",
      snapshot: {} as Resolution["snapshot"],
      snapshotFresh: true,
      regionPoints: [point("scope-b")],
    }));
    expect(value?.kind).toBe("noPoints");
  });

  test("running wins over configuration and has no action", () => {
    const value = resolve(base({ running: true }));
    expect(value).toEqual({
      kind: "running",
      messageKey: "operatingPoint:region.reasonRunning",
      action: null,
      actionEnabled: false,
    });
  });

  test("missing configuration asks to configure", () => {
    const value = resolve(base({ configured: false, config: undefined, deckResult: undefined }));
    expect(value?.kind).toBe("configure");
    expect(value?.action).toBe("configure");
    expect(value?.actionKey).toBe("operatingPoint:region.configure");
    expect(value?.actionEnabled).toBe(true);
  });

  test("stale snapshot asks to refresh and disables when deck invalid", () => {
    const ok = resolve(base({
      snapshot: {} as Resolution["snapshot"],
      snapshotFresh: false,
      staleReasons: ["netlist"],
    }));
    expect(ok?.kind).toBe("stale");
    expect(ok?.messageKey).toBe("operatingPoint:region.reasonOutdated");
    expect(ok?.action).toBe("refreshOp");
    expect(ok?.actionEnabled).toBe(true);

    const blocked = resolve(base({
      snapshot: {} as Resolution["snapshot"],
      snapshotFresh: false,
      deckResult: { valid: false } as Resolution["deckResult"],
    }));
    expect(blocked?.kind).toBe("configure");
    expect(blocked?.action).toBe("configure");
  });

  test("failed status asks to refresh", () => {
    const value = resolve(base({ status: "failed" }));
    expect(value?.kind).toBe("failed");
    expect(value?.messageKey).toBe("operatingPoint:region.reasonFailed");
    expect(value?.action).toBe("refreshOp");
  });

  test("fresh snapshot without supported points reports noPoints", () => {
    const value = resolve(base({
      status: "disabled",
      snapshot: {} as Resolution["snapshot"],
      snapshotFresh: true,
      regionPoints: [],
    }));
    expect(value?.kind).toBe("noPoints");
    expect(value?.messageKey).toBe("operatingPoint:region.reasonNoPoints");
    expect(value?.action).toBe("refreshOp");
  });

  test("ready configured scope asks to run .op", () => {
    const value = resolve(base({ status: "readyToRun" }));
    expect(value?.kind).toBe("runOp");
    expect(value?.messageKey).toBe("operatingPoint:region.reasonRunOp");
    expect(value?.action).toBe("runOp");
    expect(value?.actionEnabled).toBe(true);
  });

  test("only offers refresh when the current deck has confirmed primitives", () => {
    const fresh = { snapshot: {} as Resolution["snapshot"], snapshotFresh: true };
    expect(resolve(base({ ...fresh, primitiveBindings: [] }))?.action).toBe("configure");
    expect(resolve(base({ ...fresh, primitiveBindings: [{ path: "x1.Q1", deviceKey: "Q1",
      model: "npn", polarity: "npn", netIds: [1, 2, 0] }] }))?.kind).toBe("refreshOp");
  });

  test("configured scope with invalid deck asks to configure instead of running", () => {
    const value = resolve(base({
      status: "readyToRun",
      deckResult: { valid: false } as Resolution["deckResult"],
    }));
    expect(value?.kind).toBe("configure");
    expect(value?.action).toBe("configure");
    expect(value?.actionEnabled).toBe(true);
  });

  test("configured scope with no status falls back to configure", () => {
    const value = resolve(base({ status: "unavailable", configured: false, config: undefined, deckResult: undefined }));
    expect(value?.kind).toBe("configure");
    expect(value?.action).toBe("configure");
  });
});
