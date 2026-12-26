import { describe, expect, it } from "vitest";
import type { WorkspaceControlPoint } from "shared/imageWorkspace";
import {
  CONTROL_POINTS_MAX,
  filterControlPoints,
  nudgeControlPoint,
  parseControlPointsCsv,
  parseControlPointsJson,
  serializeControlPointsCsv,
  serializeControlPointsJson,
  setControlPointRole,
  sortControlPoints,
  updateControlPointCoords,
  validateControlPoints
} from "./registrationControlPoints";

function makePoints(count: number): WorkspaceControlPoint[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `cp-${index + 1}`,
    role: index % 3 === 0 ? "check" : index % 5 === 0 ? "disabled" : "fit",
    ref: { x: 10 + index * 3.5, y: 20 - index * 1.25 },
    move: { x: 5 + index * 2.5, y: 15 + index * 0.75 }
  }));
}

describe("registration control point utilities", () => {
  it("round-trips JSON with format metadata, roles and coordinates", () => {
    const points = makePoints(12);
    const text = serializeControlPointsJson(points);
    const parsed = JSON.parse(text);
    expect(parsed.format).toBe("mmo-chip-control-points");
    expect(parsed.coordinateSpace).toBe("native-source-pixels");
    const result = parseControlPointsJson(text);
    expect(result.ok).toBe(true);
    expect(result.points).toEqual(points);
  });

  it("accepts a bare JSON array and defaults missing roles/ids", () => {
    const result = parseControlPointsJson(
      JSON.stringify([
        { ref: { x: 1, y: 2 }, move: { x: 3, y: 4 } },
        { id: "same", role: "check", ref: { x: 5, y: 6 }, move: { x: 7, y: 8 } },
        { id: "same", ref: { x: 9, y: 10 }, move: { x: 11, y: 12 } }
      ])
    );
    expect(result.ok).toBe(true);
    expect(result.points).toEqual([
      { id: "cp-import-1", role: "fit", ref: { x: 1, y: 2 }, move: { x: 3, y: 4 } },
      { id: "same", role: "check", ref: { x: 5, y: 6 }, move: { x: 7, y: 8 } },
      { id: "same-2", role: "fit", ref: { x: 9, y: 10 }, move: { x: 11, y: 12 } }
    ]);
  });

  it("reports structured errors for invalid JSON, formats, points and roles", () => {
    expect(parseControlPointsJson("").error).toBe("empty");
    expect(parseControlPointsJson("{bad").error).toBe("invalid_json");
    expect(parseControlPointsJson('{"points": "nope"}').error).toBe("invalid_format");
    expect(parseControlPointsJson('{"format":"other","points":[]}').error).toBe("invalid_format");
    expect(parseControlPointsJson('[{"ref":{"x":1,"y":2}}]').error).toBe("invalid_point");
    expect(parseControlPointsJson('[{"ref":{"x":1,"y":2},"move":{"x":3,"y":4},"role":"bogus"}]').error).toBe("invalid_role");
    const tooMany = Array.from({ length: CONTROL_POINTS_MAX + 1 }, () => ({
      ref: { x: 0, y: 0 },
      move: { x: 0, y: 0 }
    }));
    expect(parseControlPointsJson(JSON.stringify(tooMany)).error).toBe("too_many_points");
  });

  it("round-trips CSV including quoted ids and CRLF input", () => {
    const points: WorkspaceControlPoint[] = [
      { id: "cp-1", role: "fit", ref: { x: 1.5, y: 2.25 }, move: { x: -3, y: 4.125 } },
      { id: 'weird,"id"', role: "check", ref: { x: 100, y: 200 }, move: { x: 300, y: 400 } },
      { id: "cp-\u00e9", role: "disabled", ref: { x: 0, y: 0 }, move: { x: 1, y: 1 } }
    ];
    const csv = serializeControlPointsCsv(points);
    expect(csv.split("\n")[0]).toBe("id,role,ref_x,ref_y,move_x,move_y");
    const parsed = parseControlPointsCsv(csv.replace(/\n/g, "\r\n"));
    expect(parsed.ok).toBe(true);
    expect(parsed.points).toEqual(points);
  });

  it("parses headerless CSV and reports line errors", () => {
    const parsed = parseControlPointsCsv("cp-1,fit,1,2,3,4\ncp-2,,5,6,7,8");
    expect(parsed.ok).toBe(true);
    expect(parsed.points.map((point) => point.role)).toEqual(["fit", "fit"]);
    expect(parsed.points[1].id).toBe("cp-2");

    const badNumber = parseControlPointsCsv("cp-1,fit,1,nope,3,4");
    expect(badNumber.ok).toBe(false);
    expect(badNumber.error).toBe("invalid_point");
    expect(badNumber.line).toBe(1);

    const badRole = parseControlPointsCsv("id,role,ref_x,ref_y,move_x,move_y\ncp-1,wat,1,2,3,4");
    expect(badRole.error).toBe("invalid_role");
    expect(badRole.line).toBe(2);

    const badHeader = parseControlPointsCsv("id,role,ref_x,ref_y,move_x\ncp-1,fit,1,2,3");
    expect(badHeader.error).toBe("invalid_csv");

    expect(parseControlPointsCsv("   \n").error).toBe("empty");
    expect(parseControlPointsCsv("id,role,ref_x,ref_y,move_x,move_y\n").error).toBe("empty");
  });

  it("validates arrays with unique derived ids and the 512 cap", () => {
    const empty = validateControlPoints([]);
    expect(empty.ok).toBe(true);
    expect(empty.points).toEqual([]);
    const many = validateControlPoints(Array.from({ length: CONTROL_POINTS_MAX }, () => ({ ref: { x: 0, y: 0 }, move: { x: 1, y: 1 } })));
    expect(many.ok).toBe(true);
    expect(new Set(many.points.map((point) => point.id)).size).toBe(CONTROL_POINTS_MAX);
  });

  it("sorts and filters by role and query", () => {
    const points = makePoints(10);
    const byRefX = sortControlPoints(points, "refX", "desc");
    expect(byRefX[0].id).toBe(points[9].id);
    const byRole = sortControlPoints(points, "role");
    expect(byRole[0].role).toBe("check");
    const checks = filterControlPoints(points, { roles: ["check"] });
    expect(checks.every((point) => point.role === "check")).toBe(true);
    const queryHits = filterControlPoints(points, { query: "cp-7" });
    expect(queryHits.map((point) => point.id)).toEqual(["cp-7"]);
  });

  it("nudges only the requested side and edits role/coords immutably", () => {
    const [point] = makePoints(1);
    const movedRef = nudgeControlPoint(point, "ref", 2, -3);
    expect(movedRef.ref).toEqual({ x: point.ref.x + 2, y: point.ref.y - 3 });
    expect(movedRef.move).toEqual(point.move);
    expect(point.ref).toEqual({ x: 10, y: 20 });

    const moved = nudgeControlPoint(point, "move", 1, 1);
    expect(moved.ref).toEqual(point.ref);
    expect(moved.move).toEqual({ x: point.move.x + 1, y: point.move.y + 1 });

    const points = [point];
    expect(setControlPointRole(points, point.id, "check")[0].role).toBe("check");
    expect(points[0].role).toBe("check");
    const edited = updateControlPointCoords(points, point.id, "move", "x", 42);
    expect(edited[0].move.x).toBe(42);
    expect(edited[0].ref).toEqual(point.ref);
    expect(updateControlPointCoords(points, point.id, "move", "x", Number.NaN)).toBe(points);
  });
});
