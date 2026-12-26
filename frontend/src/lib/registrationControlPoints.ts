/**
 * Control-point utilities for the advanced registration workbench:
 * CSV/JSON import/export, validation, sorting/filtering and nudging.
 *
 * All coordinates are native source-image pixels. Imported points are capped
 * at the same 512-pair storage limit used by sessions.
 */
import type { ControlPointRole } from "shared/registration";
import type { WorkspaceControlPoint } from "shared/imageWorkspace";

export const CONTROL_POINTS_MAX = 512;
export const CONTROL_POINTS_JSON_FORMAT = "mmo-chip-control-points";
export const CONTROL_POINTS_CSV_HEADER = "id,role,ref_x,ref_y,move_x,move_y";
export const CONTROL_POINT_ROLES: ControlPointRole[] = ["fit", "check", "disabled"];

export type ControlPointParseError =
  | "empty"
  | "invalid_json"
  | "invalid_format"
  | "invalid_point"
  | "invalid_role"
  | "invalid_csv"
  | "too_many_points";

export interface ControlPointParseResult {
  ok: boolean;
  points: WorkspaceControlPoint[];
  error?: ControlPointParseError;
  /** 1-based line / point index for diagnostics. */
  line?: number;
  message?: string;
}

export function normalizeControlPointRole(raw: unknown): ControlPointRole {
  return raw === "check" || raw === "disabled" ? raw : "fit";
}

export function cloneControlPoint(point: WorkspaceControlPoint): WorkspaceControlPoint {
  return {
    id: point.id,
    role: normalizeControlPointRole(point.role),
    ref: { x: point.ref.x, y: point.ref.y },
    move: { x: point.move.x, y: point.move.y }
  };
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function validId(raw: unknown, fallback: string): string {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed.length > 0 && trimmed.length <= 128) return trimmed;
  }
  return fallback;
}

function validateRawPoint(
  raw: unknown,
  index: number,
  usedIds: Set<string>
): { ok: true; point: WorkspaceControlPoint } | { ok: false; error: ControlPointParseError; message: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "invalid_point", message: `point ${index + 1} is not an object` };
  }
  const input = raw as Record<string, unknown>;
  const ref = input.ref as Record<string, unknown> | undefined;
  const move = input.move as Record<string, unknown> | undefined;
  if (
    !ref ||
    typeof ref !== "object" ||
    !move ||
    typeof move !== "object" ||
    !isFiniteNumber(ref.x) ||
    !isFiniteNumber(ref.y) ||
    !isFiniteNumber(move.x) ||
    !isFiniteNumber(move.y)
  ) {
    return {
      ok: false,
      error: "invalid_point",
      message: `point ${index + 1} needs finite ref.x/ref.y and move.x/move.y`
    };
  }
  if (input.role !== undefined && input.role !== null && input.role !== "") {
    if (input.role !== "fit" && input.role !== "check" && input.role !== "disabled") {
      return {
        ok: false,
        error: "invalid_role",
        message: `point ${index + 1} has unknown role "${String(input.role)}"`
      };
    }
  }
  let id = validId(input.id, `cp-import-${index + 1}`);
  if (usedIds.has(id)) {
    let suffix = 2;
    while (usedIds.has(`${id}-${suffix}`)) suffix++;
    id = `${id}-${suffix}`;
  }
  usedIds.add(id);
  return {
    ok: true,
    point: {
      id,
      role: normalizeControlPointRole(input.role),
      ref: { x: ref.x, y: ref.y },
      move: { x: move.x, y: move.y }
    }
  };
}

export function validateControlPoints(rawPoints: unknown[]): ControlPointParseResult {
  if (rawPoints.length > CONTROL_POINTS_MAX) {
    return {
      ok: false,
      points: [],
      error: "too_many_points",
      message: `limit is ${CONTROL_POINTS_MAX} control points`
    };
  }
  const points: WorkspaceControlPoint[] = [];
  const usedIds = new Set<string>();
  for (let index = 0; index < rawPoints.length; index++) {
    const result = validateRawPoint(rawPoints[index], index, usedIds);
    if (!result.ok) {
      return { ok: false, points: [], error: result.error, line: index + 1, message: result.message };
    }
    points.push(result.point);
  }
  return { ok: true, points };
}

export function serializeControlPointsJson(points: WorkspaceControlPoint[]): string {
  return JSON.stringify(
    {
      format: CONTROL_POINTS_JSON_FORMAT,
      version: 1,
      coordinateSpace: "native-source-pixels",
      points: points.slice(0, CONTROL_POINTS_MAX).map((point) => ({
        id: point.id,
        role: normalizeControlPointRole(point.role),
        ref: { x: point.ref.x, y: point.ref.y },
        move: { x: point.move.x, y: point.move.y }
      }))
    },
    null,
    2
  );
}

export function parseControlPointsJson(text: string): ControlPointParseResult {
  const trimmed = text.trim();
  if (!trimmed) return { ok: false, points: [], error: "empty", message: "empty file" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (error) {
    return {
      ok: false,
      points: [],
      error: "invalid_json",
      message: (error as Error).message
    };
  }
  let rawPoints: unknown;
  if (Array.isArray(parsed)) {
    rawPoints = parsed;
  } else if (parsed && typeof parsed === "object") {
    const record = parsed as Record<string, unknown>;
    if (record.format !== undefined && record.format !== CONTROL_POINTS_JSON_FORMAT) {
      return {
        ok: false,
        points: [],
        error: "invalid_format",
        message: `expected format "${CONTROL_POINTS_JSON_FORMAT}"`
      };
    }
    if (!Array.isArray(record.points)) {
      return {
        ok: false,
        points: [],
        error: "invalid_format",
        message: "missing points array"
      };
    }
    rawPoints = record.points;
  } else {
    return { ok: false, points: [], error: "invalid_format", message: "expected an object or array" };
  }
  return validateControlPoints(rawPoints as unknown[]);
}

export function serializeControlPointsCsv(points: WorkspaceControlPoint[]): string {
  const lines = [CONTROL_POINTS_CSV_HEADER];
  for (const point of points.slice(0, CONTROL_POINTS_MAX)) {
    lines.push(
      [
        csvEscape(point.id),
        normalizeControlPointRole(point.role),
        formatCoordinate(point.ref.x),
        formatCoordinate(point.ref.y),
        formatCoordinate(point.move.x),
        formatCoordinate(point.move.y)
      ].join(",")
    );
  }
  return lines.join("\n") + "\n";
}

function formatCoordinate(value: number): string {
  if (!Number.isFinite(value)) return "0";
  return String(Math.round(value * 1e6) / 1e6);
}

function csvEscape(value: string): string {
  if (/[",\r\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

/** Minimal RFC4180-ish CSV row parser (quoted fields, escaped quotes). */
function parseCsvRow(line: string): string[] {
  const fields: string[] = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      fields.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  fields.push(current);
  return fields.map((field) => field.trim());
}

export function parseControlPointsCsv(text: string): ControlPointParseResult {
  const lines = text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((line, index) => ({ text: line, line: index + 1 }))
    .filter(({ text: line }) => line.trim().length > 0);
  if (lines.length === 0) return { ok: false, points: [], error: "empty", message: "empty file" };

  let startIndex = 0;
  let columns: Record<string, number> = {
    id: 0,
    role: 1,
    ref_x: 2,
    ref_y: 3,
    move_x: 4,
    move_y: 5
  };
  const headerFields = parseCsvRow(lines[0].text).map((field) => field.toLowerCase());
  if (headerFields.includes("ref_x") || headerFields.includes("refx")) {
    columns = {};
    headerFields.forEach((name, index) => {
      const normalized = name.replace(/\s+/g, "").replace(/^ref[_.]/, "ref_").replace(/^move[_.]/, "move_");
      if (normalized === "id" || normalized === "role" || normalized === "ref_x" || normalized === "ref_y" || normalized === "move_x" || normalized === "move_y") {
        columns[normalized] = index;
      }
    });
    for (const key of ["ref_x", "ref_y", "move_x", "move_y"]) {
      if (columns[key] === undefined) {
        return {
          ok: false,
          points: [],
          error: "invalid_csv",
          line: lines[0].line,
          message: `missing column ${key}`
        };
      }
    }
    startIndex = 1;
  }

  const dataRows = lines.slice(startIndex);
  if (dataRows.length > CONTROL_POINTS_MAX) {
    return {
      ok: false,
      points: [],
      error: "too_many_points",
      message: `limit is ${CONTROL_POINTS_MAX} control points`
    };
  }
  const points: WorkspaceControlPoint[] = [];
  const usedIds = new Set<string>();
  for (let index = 0; index < dataRows.length; index++) {
    const row = dataRows[index];
    const fields = parseCsvRow(row.text);
    if (fields.length === 1 && fields[0] === "") continue;
    const refX = Number(fields[columns.ref_x]);
    const refY = Number(fields[columns.ref_y]);
    const moveX = Number(fields[columns.move_x]);
    const moveY = Number(fields[columns.move_y]);
    if (![refX, refY, moveX, moveY].every(Number.isFinite)) {
      return {
        ok: false,
        points: [],
        error: "invalid_point",
        line: row.line,
        message: `line ${row.line} has non-numeric coordinates`
      };
    }
    const rawRole = columns.role !== undefined ? fields[columns.role] : undefined;
    const role = rawRole && rawRole.length > 0 ? rawRole : "fit";
    if (role !== "fit" && role !== "check" && role !== "disabled") {
      return {
        ok: false,
        points: [],
        error: "invalid_role",
        line: row.line,
        message: `line ${row.line} has unknown role "${role}"`
      };
    }
    let id = columns.id !== undefined ? validId(fields[columns.id], `cp-import-${index + 1}`) : `cp-import-${index + 1}`;
    if (usedIds.has(id)) {
      let suffix = 2;
      while (usedIds.has(`${id}-${suffix}`)) suffix++;
      id = `${id}-${suffix}`;
    }
    usedIds.add(id);
    points.push({
      id,
      role,
      ref: { x: refX, y: refY },
      move: { x: moveX, y: moveY }
    });
  }
  if (points.length === 0) {
    return { ok: false, points: [], error: "empty", message: "no control point rows" };
  }
  return { ok: true, points };
}

export type ControlPointSortKey = "index" | "id" | "role" | "refX" | "refY" | "moveX" | "moveY";

export function sortControlPoints(
  points: WorkspaceControlPoint[],
  key: ControlPointSortKey,
  direction: "asc" | "desc" = "asc"
): WorkspaceControlPoint[] {
  const sign = direction === "desc" ? -1 : 1;
  const indexed = points.map((point, index) => ({ point, index }));
  indexed.sort((a, b) => {
    let diff = 0;
    if (key === "index") diff = a.index - b.index;
    else if (key === "id") diff = a.point.id.localeCompare(b.point.id);
    else if (key === "role") diff = normalizeControlPointRole(a.point.role).localeCompare(normalizeControlPointRole(b.point.role));
    else if (key === "refX") diff = a.point.ref.x - b.point.ref.x;
    else if (key === "refY") diff = a.point.ref.y - b.point.ref.y;
    else if (key === "moveX") diff = a.point.move.x - b.point.move.x;
    else diff = a.point.move.y - b.point.move.y;
    if (diff === 0) diff = a.index - b.index;
    return diff * sign;
  });
  return indexed.map(({ point }) => point);
}

export function filterControlPoints(
  points: WorkspaceControlPoint[],
  options: { query?: string; roles?: ControlPointRole[] } = {}
): WorkspaceControlPoint[] {
  const query = options.query?.trim().toLowerCase() ?? "";
  const roles = options.roles && options.roles.length > 0 ? new Set(options.roles) : null;
  return points.filter((point) => {
    if (roles && !roles.has(normalizeControlPointRole(point.role))) return false;
    if (!query) return true;
    const haystack = [
      point.id,
      normalizeControlPointRole(point.role),
      String(Math.round(point.ref.x * 100) / 100),
      String(Math.round(point.ref.y * 100) / 100),
      String(Math.round(point.move.x * 100) / 100),
      String(Math.round(point.move.y * 100) / 100)
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(query);
  });
}

export function nudgeControlPoint(
  point: WorkspaceControlPoint,
  side: "ref" | "move",
  dx: number,
  dy: number
): WorkspaceControlPoint {
  return {
    ...point,
    ref: side === "ref" ? { x: point.ref.x + dx, y: point.ref.y + dy } : { ...point.ref },
    move: side === "move" ? { x: point.move.x + dx, y: point.move.y + dy } : { ...point.move }
  };
}

export function setControlPointRole(
  points: WorkspaceControlPoint[],
  id: string,
  role: ControlPointRole
): WorkspaceControlPoint[] {
  return points.map((point) =>
    point.id === id ? { ...point, role: normalizeControlPointRole(role) } : point
  );
}

export function updateControlPointCoords(
  points: WorkspaceControlPoint[],
  id: string,
  side: "ref" | "move",
  axis: "x" | "y",
  value: number
): WorkspaceControlPoint[] {
  if (!Number.isFinite(value)) return points;
  return points.map((point) => {
    if (point.id !== id) return point;
    return {
      ...point,
      [side]: { ...point[side], [axis]: value }
    };
  });
}

/**
 * Merge imported points into the current list, keeping every id unique and
 * refusing the whole import when it would exceed the 512-pair cap.
 */
export function mergeControlPoints(
  existing: WorkspaceControlPoint[],
  incoming: WorkspaceControlPoint[],
  max = CONTROL_POINTS_MAX
): { ok: true; points: WorkspaceControlPoint[]; added: number } | { ok: false; error: "too_many_points" } {
  if (existing.length + incoming.length > max) return { ok: false, error: "too_many_points" };
  const used = new Set(existing.map((point) => point.id));
  const merged = existing.map(cloneControlPoint);
  for (const point of incoming) {
    let id = validId(point.id, `cp-import-${merged.length + 1}`);
    if (used.has(id)) {
      let suffix = 2;
      while (used.has(`${id}-${suffix}`)) suffix++;
      id = `${id}-${suffix}`;
    }
    used.add(id);
    merged.push({
      id,
      role: normalizeControlPointRole(point.role),
      ref: { x: point.ref.x, y: point.ref.y },
      move: { x: point.move.x, y: point.move.y }
    });
  }
  return { ok: true, points: merged, added: incoming.length };
}

/** Download helper used by the table toolbar (no-op outside the browser). */
export function downloadTextFile(filename: string, text: string, mime: string): void {
  if (typeof document === "undefined") return;
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
