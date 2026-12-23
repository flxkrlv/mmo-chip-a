import RBush from "rbush";
import {
  PROCESS_LAYERS, type Cell, type CellLayers, type CellTexts, type CellType,
  type DieAnnotations, type LayerShape, type LayerText, type LayerType, type MetalStack
} from "shared";
import { cellInstanceScale } from "../cellFootprint";
import { applyOrientation, type Point } from "../geometry";
import { shapeToPolygon } from "../extraction/common";
import { resolveLayerText, validateLayerText } from "../cellTexts";
import { COLOR_LAYER } from "../../renderer/annotations/style";
import { isGdsColor, resolveGdsLayerMap, type GdsLayerMap, type GdsSourceLayer } from "./gdsLayerMap";
import { writeLyp } from "./gdsLyp";
import {
  GDS_MAX_XY_POINTS, isGdsCoordinate, writeGds, type GdsBoundary, type GdsLibrary,
  type GdsPath, type GdsPoint, type GdsReference, type GdsStructure, type GdsText
} from "./gdsWriter";

type PhysicalObject =
  | { kind: "shape"; source: string; shape: LayerShape }
  | { kind: "wire"; source: string; from: Point; to: Point }
  | { kind: "via"; source: string; point: Point }
  | { kind: "text"; source: string; text: LayerText };

interface CellDefinition {
  type: CellType;
  objects: PhysicalObject[];
}

export interface GdsGeometry {
  sources: GdsSourceLayer[];
  top: PhysicalObject[];
  definitions: Map<string, CellDefinition>;
  cells: Cell[];
  warnings: string[];
  errors: string[];
}

const MARKERS = new Set([
  "wire_hitbox", "device_box", "bulk", "npn_id", "pnp_id", "lpnp_id", "vpnp",
  "res_id", "cap_id", "diode_id"
]);

/** Snapshot the physical sources. Photo transforms, electrical links and
 * bounding boxes never determine ownership or manufacture shapes. */
export function collectGdsGeometry(
  annotations: DieAnnotations,
  stack: MetalStack,
  colors: { wire?: Record<string, string>; via?: Record<string, string> } = {}
): GdsGeometry {
  const layerInfo = new Map<string, { name: string; color: string }>();
  for (const [layer, process] of Object.entries(PROCESS_LAYERS)) layerInfo.set(layer, process);
  for (const metal of stack.metals) layerInfo.set(metal.layer, { name: metal.name, color: colors.wire?.[metal.layer] ?? metal.color });
  const viaById = new Map(stack.vias.map((via) => [via.id, via]));
  const viaByLayer = new Map(stack.vias.map((via) => [via.layer, via]));
  for (const via of stack.vias) layerInfo.set(via.layer, { name: via.id, color: colors.via?.[via.id] ?? via.color });

  const sources = new Map<string, GdsSourceLayer>();
  let markerCount = 0;
  let discarded = 0;
  const add = (objects: PhysicalObject[], object: PhysicalObject, title?: string) => {
    objects.push(object);
    const existing = sources.get(object.source);
    if (existing) {
      existing.count++;
      return;
    }
    const meta = layerInfo.get(object.source);
    const color = meta?.color ?? COLOR_LAYER[object.source as LayerType];
    sources.set(object.source, {
      id: object.source,
      name: title ?? meta?.name ?? object.source,
      color: color && isGdsColor(color) ? color : "#808080",
      count: 1
    });
  };
  const addShapes = (objects: PhysicalObject[], layers: CellLayers | undefined) => {
    for (const [source, shapes] of Object.entries(layers ?? {})) {
      if (!shapes?.length) continue;
      if (MARKERS.has(source)) {
        markerCount += shapes.length;
        continue;
      }
      for (const shape of shapes) add(objects, { kind: "shape", source, shape });
    }
  };

  const errors: string[] = [];
  const warnings: string[] = [];
  const addTexts = (objects: PhysicalObject[], texts: CellTexts | undefined) => {
    const seen = new Set<string>();
    for (const [source, list] of Object.entries(texts ?? {})) {
      if (list === undefined) continue;
      if (!Array.isArray(list)) {
        errors.push(`Cell text layer ${source} must be a list`);
        continue;
      }
      for (const text of list) {
        const issue = validateLayerText(text);
        if (issue) {
          const id = text && typeof text === "object" && typeof (text as { id?: unknown }).id === "string"
            ? (text as { id: string }).id
            : "?";
          errors.push(`Cell text ${id} on ${source}: ${issue}`);
          continue;
        }
        if (seen.has(text.id)) {
          errors.push(`Duplicate cell text id ${text.id}`);
          continue;
        }
        seen.add(text.id);
        if (MARKERS.has(source)) {
          markerCount++;
          continue;
        }
        add(objects, { kind: "text", source, text });
      }
    }
  };
  const top: PhysicalObject[] = [];
  addShapes(top, annotations.analogLayers);
  for (const net of annotations.nets) {
    const nodes = new Map(net.nodes.map((node) => [node.id, node]));
    for (const edge of net.edges) {
      const from = nodes.get(edge.from);
      const to = nodes.get(edge.to);
      if (!from || !to) {
        discarded++;
        continue;
      }
      const source = edge.layer ?? "unassigned-wire";
      add(top, { kind: "wire", source, from, to }, edge.layer ? undefined : "Unassigned wire layer");
    }
  }
  for (const item of annotations.annotations ?? []) {
    if (item.class !== "point_via" && item.class !== "irregular_via") {
      discarded++;
      continue;
    }
    const via = item.layer ? viaById.get(item.layer) ?? viaByLayer.get(item.layer) : undefined;
    const source = via?.layer ?? `unassigned-via:${item.layer ?? ""}`;
    const title = via ? undefined : `Unassigned via layer${item.layer ? ` (${item.layer})` : ""}`;
    const geometry = item.geometry;
    if (geometry.kind === "point") {
      add(top, { kind: "via", source, point: geometry }, title);
    } else if (geometry.kind === "rectangle") {
      add(top, { kind: "shape", source, shape: { ...geometry, kind: "rect", id: item.id } }, title);
    } else if (geometry.kind === "polygon") {
      add(top, { kind: "shape", source, shape: { ...geometry, id: item.id } }, title);
    } else {
      discarded++;
    }
  }

  const used = new Set(annotations.cells.map((cell) => cell.cellTypeId));
  const definitions = new Map<string, CellDefinition>();
  for (const type of annotations.cellTypes) {
    if (!used.has(type.id)) continue;
    if (definitions.has(type.id)) {
      errors.push(`Duplicate cell definition: ${type.name} (${type.id})`);
      continue;
    }
    const objects: PhysicalObject[] = [];
    addShapes(objects, type.layers);
    addTexts(objects, type.texts);
    definitions.set(type.id, { type, objects });
  }
  for (const id of used) {
    if (!definitions.has(id)) errors.push(`Cell definition ${id} is not available`);
  }
  const empty = [...definitions.values()].filter((entry) => !entry.objects.length).length;
  if (empty) warnings.push(`${empty} placed cell types have no physical layer shapes or texts. Their references will be preserved.`);
  const templates = annotations.cellTypes.length - definitions.size;
  if (templates > 0) warnings.push(`${templates} unplaced cell types are omitted.`);
  if (markerCount) warnings.push(`${markerCount} marker, hitbox or device-box shapes or texts are omitted.`);
  if (annotations.pins?.length) warnings.push(`${annotations.pins.length} I/O points have no physical pad outline and are omitted.`);
  if (discarded) warnings.push(`${discarded} unsupported annotations or broken wire references are omitted.`);
  return { sources: [...sources.values()], top, definitions, cells: annotations.cells, warnings, errors };
}

export interface GdsExportOptions {
  map: GdsLayerMap;
  umPerPx: number;
  dbuUm: number;
  /** Source-pixel coordinate that becomes (0,0) in TOP. */
  origin: Point;
  wireWidthUm?: number;
  viaRadiusUm?: number;
  cellScale: number;
  allowSharedLayers?: boolean;
}

const positive = (value: number | undefined): value is number =>
  value !== undefined && Number.isFinite(value) && value > 0;

export interface GdsCircleApproximation {
  points: GdsPoint[];
  segments: number;
  capped: boolean;
}

export const GDS_CIRCLE_MIN_SEGMENTS = 8;
export const GDS_CIRCLE_RELATIVE_TOLERANCE = 0.001;

/**
 * Adaptive polygon approximation of an explicit circle in database units.
 * The sagitta error is bounded by max(0.5 DBU, 0.001 * radius) so very small
 * radii do not explode the vertex count while large radii remain smooth at the
 * fabrication grid. Vertices are rounded to integer DBU after sampling.
 */
export function approximateGdsCircle(
  centerX: number,
  centerY: number,
  radius: number,
  maxPoints: number = GDS_MAX_XY_POINTS - 1
): GdsCircleApproximation {
  if (!Number.isFinite(centerX) || !Number.isFinite(centerY) ||
      !Number.isFinite(radius) || radius <= 0) {
    throw new Error(`Invalid GDSII circle: center (${centerX}, ${centerY}), radius ${radius}`);
  }
  if (!Number.isInteger(maxPoints) || maxPoints < 4) {
    throw new Error(`Invalid GDSII circle vertex cap: ${maxPoints}`);
  }
  const tolerance = Math.max(0.5, GDS_CIRCLE_RELATIVE_TOLERANCE * radius);
  const ratio = 1 - tolerance / radius;
  let segments: number;
  if (ratio <= -1) {
    segments = GDS_CIRCLE_MIN_SEGMENTS;
  } else if (ratio >= 1) {
    segments = maxPoints;
  } else {
    const step = Math.acos(ratio);
    segments = step > 0 ? Math.ceil(Math.PI / step) : maxPoints;
  }
  segments = Math.max(GDS_CIRCLE_MIN_SEGMENTS, segments);
  const capped = segments > maxPoints;
  if (capped) segments = maxPoints;
  const points: GdsPoint[] = [];
  for (let i = 0; i < segments; i++) {
    const theta = (i / segments) * Math.PI * 2;
    points.push({
      x: dbu(centerX + radius * Math.cos(theta)),
      y: dbu(centerY + radius * Math.sin(theta))
    });
  }
  return { points, segments, capped };
}

function dbu(value: number): number {
  const rounded = Math.sign(value) * Math.round(Math.abs(value));
  if (!isGdsCoordinate(rounded)) throw new Error(`Coordinate or width exceeds signed 32-bit GDSII DBU: ${value}`);
  return rounded || 0;
}

function structureName(name: string, taken: Set<string>): string {
  const base = name.replace(/[^A-Za-z0-9_?$]/g, "_") || "CELL";
  let result = base.slice(0, 32);
  let serial = 1;
  while (taken.has(result)) {
    const suffix = `_${++serial}`;
    result = base.slice(0, 32 - suffix.length) + suffix;
  }
  taken.add(result);
  return result;
}

function equal(a: Point, b: Point) {
  return a.x === b.x && a.y === b.y;
}

function orient(a: GdsPoint, b: GdsPoint, c: GdsPoint): bigint {
  return BigInt(b.x - a.x) * BigInt(c.y - a.y) - BigInt(b.y - a.y) * BigInt(c.x - a.x);
}

function simpleRing(points: GdsPoint[]): boolean {
  // A tree makes checking longer traced polygon outlines inexpensive
  // while keeping the crossing predicate exact in signed integer units.
  const edges = points.map((a, i) => {
    const b = points[(i + 1) % points.length];
    return {
      i, a, b, minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y),
      maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y)
    };
  });
  const tree = new RBush<(typeof edges)[number]>().load(edges);
  for (const e of edges) {
    for (const other of tree.search(e)) {
      if (other.i <= e.i + 1 || (e.i === 0 && other.i === edges.length - 1)) continue;
      if (orient(e.a, e.b, other.a) * orient(e.a, e.b, other.b) <= 0n &&
          orient(other.a, other.b, e.a) * orient(other.a, other.b, e.b) <= 0n) return false;
    }
  }
  return true;
}

function cleanBoundary(points: GdsPoint[]): GdsPoint[] | null {
  const clean = points.filter((p, i) => i === 0 || !equal(p, points[i - 1]));
  if (clean.length > 1 && equal(clean[0], clean[clean.length - 1])) clean.pop();
  if (clean.length < 3) return null;
  if (clean.length >= GDS_MAX_XY_POINTS) throw new Error("A polygon has too many vertices for a GDSII XY record");
  let area = 0n;
  for (let i = 1; i < clean.length - 1; i++) area += orient(clean[0], clean[i], clean[i + 1]);
  // Triangles cannot self-intersect. For larger rings reject crossings and
  // non-adjacent touches rather than letting readers fill them differently.
  return area !== 0n && (clean.length === 3 || simpleRing(clean)) ? clean : null;
}

interface DbuBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function structureBounds(structure: GdsStructure, dbuUm: number): DbuBounds | null {
  const r = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  const include = (points: GdsPoint[], padding = 0) => {
    for (const point of points) {
      r.minX = Math.min(r.minX, point.x - padding);
      r.minY = Math.min(r.minY, point.y - padding);
      r.maxX = Math.max(r.maxX, point.x + padding);
      r.maxY = Math.max(r.maxY, point.y + padding);
    }
  };
  for (const boundary of structure.boundaries) include(boundary.points);
  for (const path of structure.paths ?? []) include(path.points, path.width / 2);
  for (const text of structure.texts ?? []) {
    // Text height is stored in user units (µm) while coordinates are DBU;
    // pad the anchor in both axes so rotated/mirrored anchors stay in range.
    const pad = Math.max(1, Math.ceil(text.height / dbuUm));
    include([{ x: text.x, y: text.y }], pad);
  }
  return r.minX === Infinity ? null : r;
}

function validateExtent(bounds: DbuBounds | null, ref?: GdsReference): void {
  if (!bounds) return;
  for (const x of [bounds.minX, bounds.maxX]) {
    for (const y of [bounds.minY, bounds.maxY]) {
      const point = ref
        ? applyOrientation({ x, y }, { rotation: ref.angle as Cell["rotation"], flippedV: ref.mirror }, 0, 0)
        : { x, y };
      if (!isGdsCoordinate(Math.floor(point.x + (ref?.x ?? 0))) ||
          !isGdsCoordinate(Math.ceil(point.x + (ref?.x ?? 0))) ||
          !isGdsCoordinate(Math.floor(point.y + (ref?.y ?? 0))) ||
          !isGdsCoordinate(Math.ceil(point.y + (ref?.y ?? 0)))) {
        throw new Error(`Geometry extends beyond signed 32-bit GDSII DBU${ref ? ` in ${ref.structure}` : ""}. Set a larger DBU or adjust the origin.`);
      }
    }
  }
}

/** Build the hierarchy without changing or flattening the project model. */
export function buildGdsExport(geometry: GdsGeometry, options: GdsExportOptions) {
  if (geometry.errors.length) throw new Error(geometry.errors.join("\n"));
  if (!positive(options.umPerPx)) throw new Error("Set a positive physical scale (µm per image pixel) before exporting");
  if (!positive(options.dbuUm)) throw new Error("Set a positive GDSII database unit (µm)");
  if (!Number.isFinite(options.origin.x) || !Number.isFinite(options.origin.y)) throw new Error("Export origin must be finite");
  const { rows, errors, conflicts } = resolveGdsLayerMap(options.map, geometry.sources);
  if (errors.length) throw new Error(errors.join("\n"));
  if (conflicts.length && !options.allowSharedLayers) {
    throw new Error(`Confirm shared GDSII layer/datatype pairs:\n${conflicts.join("\n")}`);
  }
  const mapped = new Map(rows.map((row) => [row.source, row]));
  const pxToDbu = options.umPerPx / options.dbuUm;
  const pointToDbu = ({ x, y }: Point): GdsPoint => ({ x: dbu(x * pxToDbu), y: dbu(-y * pxToDbu) });
  const topPoint = ({ x, y }: Point) => pointToDbu({ x: x - options.origin.x, y: y - options.origin.y });
  const topDbuFloat = ({ x, y }: Point) => ({
    x: (x - options.origin.x) * pxToDbu,
    y: -(y - options.origin.y) * pxToDbu
  });
  let skipped = 0;
  let cappedCircles = 0;
  const buildShapes = (
    objects: PhysicalObject[],
    convert: (p: Point) => GdsPoint,
    scale: number,
    toDbuFloat: (p: Point) => { x: number; y: number }
  ) => {
    const boundaries: GdsBoundary[] = [];
    const paths: GdsPath[] = [];
    const texts: GdsText[] = [];
    for (const object of objects) {
      const target = mapped.get(object.source);
      if (!target) continue;
      const { layer, datatype } = target;
      if (object.kind === "text") {
        const resolved = resolveLayerText(object.text);
        const anchor = convert({ x: resolved.x, y: resolved.y });
        texts.push({
          layer,
          datatype,
          x: anchor.x,
          y: anchor.y,
          text: resolved.text,
          // Cell structures already carry the instance scale, so the nominal
          // height scales with the geometry and the SREF stays at mag 1.
          height: resolved.heightUm * scale,
          angle: resolved.angle,
          mirror: resolved.mirror,
          font: resolved.font,
          align: resolved.align,
          valign: resolved.valign
        });
        continue;
      }
      if (object.kind === "wire") {
        if (!positive(options.wireWidthUm)) throw new Error("Specify a positive physical width for annotated wires");
        const from = convert(object.from);
        const to = convert(object.to);
        const width = dbu(options.wireWidthUm / options.dbuUm);
        if (width > 0 && !equal(from, to)) paths.push({ layer, datatype, width, endStyle: 1, points: [from, to] });
        else skipped++;
      } else {
        let shape: LayerShape;
        const explicitCircle = object.kind === "shape" && object.shape.kind === "circle";
        if (object.kind === "via") {
          if (!positive(options.viaRadiusUm)) throw new Error("Specify a positive physical radius for point vias");
          shape = {
            id: "", kind: "circle", x: object.point.x, y: object.point.y,
            radius: options.viaRadiusUm / options.umPerPx
          };
        } else shape = object.shape;
        if (shape.kind === "line") {
          const from = convert({ x: shape.x1, y: shape.y1 });
          const to = convert({ x: shape.x2, y: shape.y2 });
          const width = dbu(shape.width * scale * pxToDbu);
          if (width <= 0) {
            skipped++;
            continue;
          }
          if (!equal(from, to)) {
            paths.push({ layer, datatype, width, endStyle: 0, points: [from, to] });
            continue;
          }
          if (shape.x1 !== shape.x2 || shape.y1 !== shape.y2) {
            skipped++;
            continue;
          }
        }
        if ((shape.kind === "point" && !positive(shape.size)) || (shape.kind === "circle" && !positive(shape.radius))) {
          skipped++;
          continue;
        }
        if (explicitCircle && shape.kind === "circle") {
          const center = toDbuFloat({ x: shape.x, y: shape.y });
          const approximation = approximateGdsCircle(
            center.x,
            center.y,
            shape.radius * scale * pxToDbu
          );
          if (approximation.capped) cappedCircles++;
          const ring = cleanBoundary(approximation.points);
          if (ring) boundaries.push({ layer, datatype, points: ring });
          else skipped++;
          continue;
        }
        const ring = cleanBoundary(shapeToPolygon(shape).map(convert));
        if (ring) boundaries.push({ layer, datatype, points: ring });
        else skipped++;
      }
    }
    return { boundaries, paths, texts };
  };

  const top: GdsStructure & { references: GdsReference[] } = {
    name: "TOP", ...buildShapes(geometry.top, topPoint, 1, topDbuFloat), references: []
  };
  validateExtent(structureBounds(top, options.dbuUm));
  const names = new Set([top.name]);
  const structures: GdsStructure[] = [top];
  const variants = new Map<string, Map<number, { name: string; bounds: DbuBounds | null }>>();
  for (const cell of geometry.cells) {
    const { type, objects } = geometry.definitions.get(cell.cellTypeId)!;
    const scale = cellInstanceScale(cell, type, options.cellScale);
    if (!positive(scale)) throw new Error(`Invalid cell scale for ${type.name} (${cell.id})`);
    const rotation = cell.rotation ?? 0;
    if (![0, 90, 180, 270].includes(rotation)) throw new Error(`Unsupported rotation on cell ${cell.id}`);
    let byScale = variants.get(type.id);
    if (!byScale) variants.set(type.id, (byScale = new Map()));
    let variant = byScale.get(scale);
    if (!variant) {
      const name = structureName(byScale.size ? `${type.name}_V${byScale.size + 1}` : type.name, names);
      const structure = {
        name,
        ...buildShapes(
          objects,
          (p) => pointToDbu({ x: p.x * scale, y: p.y * scale }),
          scale,
          (p) => ({ x: p.x * scale * pxToDbu, y: -p.y * scale * pxToDbu })
        )
      };
      structures.push(structure);
      const bounds = structureBounds(structure, options.dbuUm);
      validateExtent(bounds);
      variant = { name, bounds };
      byScale.set(scale, variant);
    }
    const w = type.cropRect.width * scale;
    const h = type.cropRect.height * scale;
    const shift = applyOrientation({ x: 0, y: 0 }, cell, w, h);
    // Y-down placement conjugated by the Y reflection. GDS reflects about
    // its local X axis first, then rotates CCW. The image of +X fixes angle.
    const axis = applyOrientation({ x: 1, y: 0 }, cell, 0, 0);
    const angle = (Math.round(Math.atan2(-axis.y, axis.x) * 180 / Math.PI) + 360) % 360;
    const ref = {
      ...topPoint({ x: cell.x + shift.x, y: cell.y + shift.y }),
      structure: variant.name,
      mirror: !!cell.flippedH !== !!cell.flippedV,
      angle
    };
    validateExtent(variant.bounds, ref);
    top.references.push(ref);
  }
  const library: GdsLibrary = { name: "MMOCHIP", dbuUm: options.dbuUm, structures };
  const boundaries = structures.reduce((sum, s) => sum + s.boundaries.length, 0);
  const paths = structures.reduce((sum, s) => sum + (s.paths?.length ?? 0), 0);
  const texts = structures.reduce((sum, s) => sum + (s.texts?.length ?? 0), 0);
  if (boundaries + paths + texts === 0) throw new Error("No mapped physical geometry remains to export");
  const warnings = [...geometry.warnings];
  if (cappedCircles) {
    warnings.push(`${cappedCircles} circle(s) were capped at the GDSII vertex limit; increase the database unit for finer approximation.`);
  }
  if (skipped) warnings.push(`${skipped} degenerate or self-intersecting shapes were omitted.`);
  return {
    library, layers: rows,
    counts: { structures: structures.length, references: top.references.length, boundaries, paths, texts },
    warnings
  };
}

export function serializeGdsExport(result: ReturnType<typeof buildGdsExport>, includeLyp: boolean) {
  return { gds: writeGds(result.library), lyp: includeLyp ? writeLyp(result.layers) : null };
}
