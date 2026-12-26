import { describe, expect, it } from "vitest";
import { defaultModelSpec, type RegistrationModelSpec } from "shared/registration";
import {
  defaultRegistrationDisplay,
  defaultExportConfig,
  identityTransform,
  type WorkspaceControlPoint,
  type WorkspaceRegistration
} from "shared/imageWorkspace";
import {
  compareRegistrationModels,
  createRegistrationDraft,
  defaultCompareModelSpecs,
  draftToApplied,
  estimateRegistrationOutput,
  isAppliedStale,
  isDraftStale,
  minimumFitPoints,
  resolveActiveRegistration
} from "./registrationWorkbench";

function affinePoint(index: number, role: "fit" | "check" = "fit"): WorkspaceControlPoint {
  const mx = 20 + (index % 4) * 40 + (index % 2) * 7;
  const my = 30 + Math.floor(index / 4) * 35 + (index % 3) * 4;
  const rx = 1.08 * mx + 0.04 * my + 12;
  const ry = -0.03 * mx + 0.96 * my + 8;
  return {
    id: `cp-${index + 1}`,
    role,
    move: { x: mx, y: my },
    ref: { x: rx, y: ry }
  };
}

function groundTruthPoints(): WorkspaceControlPoint[] {
  return Array.from({ length: 10 }, (_, index) => affinePoint(index, index >= 8 ? "check" : "fit"));
}

function registration(partial: Partial<WorkspaceRegistration> = {}): WorkspaceRegistration {
  return {
    selectedModel: defaultModelSpec("affine"),
    appliedModel: null,
    display: defaultRegistrationDisplay(),
    ...partial
  };
}

describe("registration workbench helpers", () => {
  it("fits a draft over fit points only and records provenance", () => {
    const points = groundTruthPoints();
    const result = createRegistrationDraft(defaultModelSpec("affine"), points);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.draft.model.kind).toBe("affine");
    expect(result.draft.fitPointCount).toBe(8);
    expect(result.draft.fitPointIds).toEqual(points.slice(0, 8).map((point) => point.id));
    expect(result.draft.fitRms).toBeLessThan(1e-6);
    expect(result.draft.checkPointCount).toBe(2);
    expect(result.draft.checkRms).toBeLessThan(1e-6);
    expect(result.draft.signature).toContain(":");
    expect(result.draft.spec.kind).toBe("affine");
  });

  it("returns the shared structured error when fit fails", () => {
    const result = createRegistrationDraft(defaultModelSpec("homography"), [groundTruthPoints()[0]]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe("too_few_points");
  });

  it("reports minimum point requirements for every model", () => {
    expect(minimumFitPoints("translation")).toBe(1);
    expect(minimumFitPoints("similarity")).toBe(2);
    expect(minimumFitPoints("affine")).toBe(3);
    expect(minimumFitPoints("homography")).toBe(4);
    expect(minimumFitPoints("polynomial2")).toBe(6);
    expect(minimumFitPoints("polynomial3")).toBe(10);
    expect(minimumFitPoints("tps")).toBe(3);
    expect(minimumFitPoints("piecewiseAffine")).toBe(3);
  });

  it("detects stale drafts and applied models when fit points change", () => {
    const points = groundTruthPoints();
    const fitted = createRegistrationDraft(defaultModelSpec("affine"), points);
    expect(fitted.ok).toBe(true);
    if (!fitted.ok) return;
    const applied = draftToApplied(fitted.draft);
    expect(isDraftStale(fitted.draft, points)).toBe(false);
    expect(isAppliedStale(applied, points)).toBe(false);

    const moved = points.map((point) =>
      point.id === "cp-1" ? { ...point, ref: { x: point.ref.x + 2, y: point.ref.y } } : point
    );
    expect(isDraftStale(fitted.draft, moved)).toBe(true);
    expect(isAppliedStale(applied, moved)).toBe(true);

    const roleChanged = points.map((point) =>
      point.id === "cp-1" ? { ...point, role: "check" as const } : point
    );
    expect(isAppliedStale(applied, roleChanged)).toBe(true);

    const disabledChanged = points.map((point) =>
      point.id === "cp-9" ? { ...point, role: "disabled" as const } : point
    );
    expect(isAppliedStale(applied, disabledChanged)).toBe(false);
  });

  it("falls back to fit point ids when an applied model has no signature", () => {
    const points = groundTruthPoints();
    const fitted = createRegistrationDraft(defaultModelSpec("affine"), points);
    if (!fitted.ok) throw new Error("fit failed");
    const applied = draftToApplied(fitted.draft);
    delete applied.signature;
    expect(isAppliedStale(applied, points)).toBe(false);
    const removed = points.filter((point) => point.id !== "cp-1");
    expect(isAppliedStale(applied, removed)).toBe(true);
  });

  it("selects draft over applied over legacy, never stale draft", () => {
    const points = groundTruthPoints();
    const fitted = createRegistrationDraft(defaultModelSpec("affine"), points);
    if (!fitted.ok) throw new Error("fit failed");
    const applied = draftToApplied(fitted.draft);
    const base = {
      transform: identityTransform(),
      points,
      registration: registration({ appliedModel: applied })
    };

    const withDraft = resolveActiveRegistration({ ...base, draft: fitted.draft });
    expect(withDraft.source).toBe("draft");
    expect(withDraft.draftStale).toBe(false);
    expect(withDraft.stats.fitRms).toBeLessThan(1e-6);

    const modified = points.map((point) =>
      point.id === "cp-1" ? { ...point, ref: { x: point.ref.x + 5, y: point.ref.y } } : point
    );
    const staleDraft = resolveActiveRegistration({
      transform: identityTransform(),
      points: modified,
      registration: registration({ appliedModel: applied }),
      draft: fitted.draft
    });
    expect(staleDraft.source).toBe("applied");
    expect(staleDraft.draftStale).toBe(true);
    expect(staleDraft.appliedStale).toBe(true);

    const staleApplied = resolveActiveRegistration({
      transform: identityTransform(),
      points: modified,
      registration: registration({ appliedModel: applied }),
      draft: null
    });
    expect(staleApplied.source).toBe("applied");
    expect(staleApplied.appliedStale).toBe(true);

    const legacy = resolveActiveRegistration({
      transform: { ...identityTransform(), dx: 4, dy: -2 },
      points,
      registration: registration({ appliedModel: null }),
      draft: null
    });
    expect(legacy.source).toBe("legacy");
    expect(legacy.model.kind).toBe("similarity");
    expect(legacy.stats.fitCount).toBe(8);
  });

  it("compares candidate models over fit points and reports failures honestly", () => {
    const points = groundTruthPoints();
    const specs: RegistrationModelSpec[] = [
      defaultModelSpec("translation"),
      defaultModelSpec("affine"),
      defaultModelSpec("homography"),
      defaultModelSpec("tps")
    ];
    const rows = compareRegistrationModels(points, specs);
    expect(rows.map((row) => row.modelKind)).toEqual(["translation", "affine", "homography", "tps"]);
    expect(rows.every((row) => row.ok)).toBe(true);
    const affine = rows[1];
    expect(affine.fitCount).toBe(8);
    expect(affine.checkCount).toBe(2);
    expect(affine.fitRms).toBeLessThan(1e-6);
    expect(affine.checkRms).not.toBeNull();
    expect(affine.checkRms!).toBeLessThan(1e-6);
    expect(rows[0].fitRms).toBeGreaterThan(1);

    const failed = compareRegistrationModels([points[0]], [defaultModelSpec("homography")]);
    expect(failed[0].ok).toBe(false);
    expect(failed[0].error).toBe("too_few_points");
    expect(defaultCompareModelSpecs()).toHaveLength(8);
  });

  it("estimates reference and moving-bounds output dimensions", () => {
    const fitted = createRegistrationDraft(defaultModelSpec("affine"), groundTruthPoints());
    if (!fitted.ok) throw new Error("fit failed");
    const reference = estimateRegistrationOutput({
      frame: "reference",
      refWidth: 640,
      refHeight: 480,
      moveWidth: 320,
      moveHeight: 240,
      model: fitted.draft.model
    });
    expect(reference).toMatchObject({ width: 640, height: 480, valid: true, frame: "reference" });

    const bounds = estimateRegistrationOutput({
      frame: "movingBounds",
      refWidth: 640,
      refHeight: 480,
      moveWidth: 320,
      moveHeight: 240,
      model: fitted.draft.model
    });
    expect(bounds.valid).toBe(true);
    expect(bounds.width).toBeGreaterThan(300);
    expect(bounds.height).toBeGreaterThan(200);
    expect(defaultExportConfig(2).frame).toBe("reference");
  });
});
