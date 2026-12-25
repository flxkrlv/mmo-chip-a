/**
 * GDSII stream writer. Record framing, INT2/INT4, ASCII, REAL8 and the
 * library/BOUNDARY stream are adapted from the local contributor's MIT
 * `frontend/src/lib/export/gdsWriter.ts` (see docs/reports/gdsii-core-audit.md).
 * This module works in integer database units with no project dependencies.
 */
export interface GdsPoint {
  x: number;
  y: number;
}

interface GdsLayer {
  layer: number;
  datatype: number;
}

export interface GdsBoundary extends GdsLayer {
  /** Open ring; the writer adds the closing vertex. */
  points: GdsPoint[];
}

export interface GdsPath extends GdsLayer {
  points: GdsPoint[];
  width: number;
  /** 0: flush, 1: round, 2: extended square. */
  endStyle: 0 | 1 | 2;
}

export interface GdsReference extends GdsPoint {
  structure: string;
  angle: number;
  mirror: boolean;
  magnification?: number;
}

export interface GdsText extends GdsLayer {
  x: number;
  y: number;
  text: string;
  /** Nominal physical/nominal text height in user units (µm) -> REAL8 MAG. */
  height: number;
  /** Physical CCW rotation in degrees. */
  angle: number;
  mirror: boolean;
  font: 0 | 1 | 2 | 3;
  align: "left" | "center" | "right";
  valign: "top" | "middle" | "bottom";
}

export interface GdsStructure {
  name: string;
  boundaries: GdsBoundary[];
  paths?: GdsPath[];
  texts?: GdsText[];
  references?: GdsReference[];
}

export interface GdsLibrary {
  name: string;
  /** With 1 µm user units, this is also DBU in user units. */
  dbuUm: number;
  structures: GdsStructure[];
}

const record = {
  HEADER: 0x00, BGNLIB: 0x01, LIBNAME: 0x02, UNITS: 0x03, ENDLIB: 0x04,
  BGNSTR: 0x05, STRNAME: 0x06, ENDSTR: 0x07, BOUNDARY: 0x08, PATH: 0x09,
  SREF: 0x0a, TEXT: 0x0c, LAYER: 0x0d, DATATYPE: 0x0e, WIDTH: 0x0f, XY: 0x10,
  ENDEL: 0x11, SNAME: 0x12, TEXTTYPE: 0x16, PRESENTATION: 0x17, STRING: 0x19,
  STRANS: 0x1a, MAG: 0x1b, ANGLE: 0x1c, PATHTYPE: 0x21
};
const type = { none: 0, bitArray: 1, int2: 2, int4: 3, real8: 5, ascii: 6 };
export const GDS_MIN_DBU = -2147483648;
export const GDS_MAX_DBU = 2147483647;
export const GDS_MAX_LAYER = 255;
export const GDS_MAX_XY_POINTS = 8191;

export function isGdsCoordinate(value: number): boolean {
  return Number.isInteger(value) && value >= GDS_MIN_DBU && value <= GDS_MAX_DBU;
}

export function isGdsLayerNumber(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= GDS_MAX_LAYER;
}

/** GDS REAL8 is sign and biased base-16 exponent plus a 56-bit mantissa. */
export function gdsReal8(value: number): Uint8Array {
  if (!Number.isFinite(value)) throw new Error("Non-finite GDSII REAL8");
  const out = new Uint8Array(8);
  if (value === 0) return out;

  let fraction = Math.abs(value);
  let exponent = 0;
  while (fraction >= 1) {
    fraction /= 16;
    exponent++;
  }
  while (fraction < 1 / 16) {
    fraction *= 16;
    exponent--;
  }
  let mantissa = 0n;
  for (let i = 0; i < 14; i++) {
    const scaled = fraction * 16;
    const digit = Math.floor(scaled);
    fraction = scaled - digit;
    mantissa = (mantissa << 4n) | BigInt(digit);
  }
  if (fraction >= 0.5) {
    mantissa++;
    if (mantissa === 1n << 56n) {
      mantissa >>= 4n;
      exponent++;
    }
  }
  if (exponent < -64 || exponent > 63) throw new Error(`GDSII REAL8 out of range: ${value}`);
  out[0] = (exponent + 64) | (value < 0 ? 0x80 : 0);
  for (let i = 7; i > 0; i--) {
    out[i] = Number(mantissa & 0xffn);
    mantissa >>= 8n;
  }
  return out;
}

class StreamWriter {
  private readonly chunks: Uint8Array[] = [];

  write(tag: number, dataType = type.none, payload?: Uint8Array): void {
    const raw = 4 + (payload?.length ?? 0);
    const length = raw + raw % 2;
    if (length > 65534) throw new Error(`GDSII record ${tag} exceeds the stream length limit`);
    const bytes = new Uint8Array(length);
    const view = new DataView(bytes.buffer);
    view.setUint16(0, length);
    bytes[2] = tag;
    bytes[3] = dataType;
    if (payload) bytes.set(payload, 4);
    this.chunks.push(bytes);
  }

  int2(tag: number, values: number[]): void {
    const bytes = new Uint8Array(values.length * 2);
    const view = new DataView(bytes.buffer);
    values.forEach((value, i) => view.setInt16(i * 2, value));
    this.write(tag, type.int2, bytes);
  }

  int4(tag: number, value: number): void {
    if (!isGdsCoordinate(value)) throw new Error(`GDSII INT4 out of range: ${value}`);
    const buf = new Uint8Array(4);
    new DataView(buf.buffer).setInt32(0, value);
    this.write(tag, type.int4, buf);
  }

  ascii(tag: number, name: string): void {
    this.write(tag, type.ascii, Uint8Array.from(name, (c) => c.charCodeAt(0)));
  }

  xy(points: GdsPoint[], close = false): void {
    const count = points.length + Number(close);
    if (count < (close ? 4 : 1) || count > GDS_MAX_XY_POINTS) {
      throw new Error(`GDSII XY record has an unsupported vertex count: ${count}`);
    }
    const payload = new Uint8Array(count * 8);
    const view = new DataView(payload.buffer);
    for (let i = 0; i < count; i++) {
      const { x, y } = points[i % points.length];
      if (!isGdsCoordinate(x) || !isGdsCoordinate(y)) throw new Error(`GDSII coordinate out of range: (${x}, ${y})`);
      view.setInt32(i * 8, x);
      view.setInt32(i * 8 + 4, y);
    }
    this.write(record.XY, type.int4, payload);
  }

  layer({ layer, datatype }: GdsLayer): void {
    if (!isGdsLayerNumber(layer) || !isGdsLayerNumber(datatype)) {
      throw new Error(`Invalid GDSII layer/datatype: ${layer}/${datatype}`);
    }
    this.int2(record.LAYER, [layer]);
    this.int2(record.DATATYPE, [datatype]);
  }

  result(): Uint8Array {
    const out = new Uint8Array(this.chunks.reduce((n, chunk) => n + chunk.length, 0));
    let offset = 0;
    for (const chunk of this.chunks) {
      out.set(chunk, offset);
      offset += chunk.length;
    }
    return out;
  }
}

function validateText(text: GdsText): void {
  if (!isGdsLayerNumber(text.layer) || !isGdsLayerNumber(text.datatype)) {
    throw new Error(`Invalid GDSII layer/datatype: ${text.layer}/${text.datatype}`);
  }
  if (!isGdsCoordinate(text.x) || !isGdsCoordinate(text.y)) {
    throw new Error(`GDSII text coordinate out of range: (${text.x}, ${text.y})`);
  }
  if (!Number.isFinite(text.height) || text.height <= 0) {
    throw new Error("GDSII text height must be a finite number greater than 0");
  }
  if (!Number.isFinite(text.angle)) {
    throw new Error("GDSII text angle must be finite");
  }
  if (typeof text.mirror !== "boolean") {
    throw new Error("GDSII text mirror must be a boolean");
  }
  if (!(text.font === 0 || text.font === 1 || text.font === 2 || text.font === 3)) {
    throw new Error("GDSII text font must be 0, 1, 2 or 3");
  }
  if (text.align !== "left" && text.align !== "center" && text.align !== "right") {
    throw new Error(`Invalid GDSII text horizontal alignment: ${text.align}`);
  }
  if (text.valign !== "top" && text.valign !== "middle" && text.valign !== "bottom") {
    throw new Error(`Invalid GDSII text vertical alignment: ${text.valign}`);
  }
  if (typeof text.text !== "string" || text.text.length < 1 || text.text.length > 512) {
    throw new Error("GDSII text string must be 1..512 characters");
  }
  for (let i = 0; i < text.text.length; i++) {
    const code = text.text.charCodeAt(i);
    if (code < 0x20 || code > 0x7e) {
      throw new Error("GDSII text string must be printable ASCII");
    }
  }
}

function validateStructures(lib: GdsLibrary): void {
  const validName = /^[A-Za-z0-9_?$]{1,32}$/;
  if (!validName.test(lib.name)) throw new Error(`Invalid GDSII library name: ${lib.name}`);
  const structures = new Map<string, GdsStructure>();
  for (const structure of lib.structures) {
    if (!validName.test(structure.name) || structures.has(structure.name)) {
      throw new Error(`Invalid or duplicate GDSII structure name: ${structure.name}`);
    }
    structures.set(structure.name, structure);
  }
  const visited = new Set<string>();
  const active = new Set<string>();
  const visit = (name: string) => {
    if (visited.has(name)) return;
    if (active.has(name)) throw new Error(`Cyclic GDSII structure reference: ${name}`);
    const structure = structures.get(name);
    if (!structure) throw new Error(`Missing GDSII structure: ${name}`);
    active.add(name);
    for (const ref of structure.references ?? []) visit(ref.structure);
    active.delete(name);
    visited.add(name);
  };
  for (const name of structures.keys()) visit(name);
}

export function writeGds(lib: GdsLibrary): Uint8Array {
  if (!(lib.dbuUm > 0) || !Number.isFinite(lib.dbuUm) || lib.dbuUm * 1e-6 === 0) {
    throw new Error("GDSII database unit must be positive");
  }
  validateStructures(lib);
  const w = new StreamWriter();
  const now = new Date();
  const time = [now.getFullYear(), now.getMonth() + 1, now.getDate(), now.getHours(), now.getMinutes(), now.getSeconds()];
  const dates = [...time, ...time];
  const units = new Uint8Array(16);
  units.set(gdsReal8(lib.dbuUm));
  units.set(gdsReal8(lib.dbuUm * 1e-6), 8);
  w.int2(record.HEADER, [600]);
  w.int2(record.BGNLIB, dates);
  w.ascii(record.LIBNAME, lib.name);
  w.write(record.UNITS, type.real8, units);

  for (const structure of lib.structures) {
    w.int2(record.BGNSTR, dates);
    w.ascii(record.STRNAME, structure.name);
    for (const boundary of structure.boundaries) {
      w.write(record.BOUNDARY);
      w.layer(boundary);
      w.xy(boundary.points, true);
      w.write(record.ENDEL);
    }
    for (const path of structure.paths ?? []) {
      if (path.points.length < 2 || path.width <= 0 || ![0, 1, 2].includes(path.endStyle)) {
        throw new Error("Invalid GDSII path width, end style or vertices");
      }
      w.write(record.PATH);
      w.layer(path);
      w.int2(record.PATHTYPE, [path.endStyle]);
      w.int4(record.WIDTH, path.width);
      w.xy(path.points);
      w.write(record.ENDEL);
    }
    for (const text of structure.texts ?? []) {
      validateText(text);
      w.write(record.TEXT);
      // TEXT elements use LAYER + TEXTTYPE (there is no DATATYPE record).
      w.int2(record.LAYER, [text.layer]);
      w.int2(record.TEXTTYPE, [text.datatype]);
      const hcode = text.align === "left" ? 0 : text.align === "center" ? 1 : 2;
      const vcode = text.valign === "top" ? 0 : text.valign === "middle" ? 1 : 2;
      // GDSII PRESENTATION bit numbering: horizontal bits 14-15 (low two bits),
      // vertical bits 12-13 (<<2), font bits 10-11 (<<4).
      const presentation = ((text.font & 3) << 4) | ((vcode & 3) << 2) | (hcode & 3);
      w.write(record.PRESENTATION, type.bitArray, new Uint8Array([presentation >> 8, presentation & 0xff]));
      w.write(record.STRANS, type.bitArray, new Uint8Array([text.mirror ? 0x80 : 0, 0]));
      w.write(record.MAG, type.real8, gdsReal8(text.height));
      w.write(record.ANGLE, type.real8, gdsReal8(text.angle));
      w.xy([{ x: text.x, y: text.y }]);
      w.ascii(record.STRING, text.text);
      w.write(record.ENDEL);
    }
    for (const ref of structure.references ?? []) {
      if (!Number.isFinite(ref.angle) || (ref.magnification !== undefined && !(ref.magnification > 0))) {
        throw new Error(`Invalid GDSII reference transform: ${ref.structure}`);
      }
      w.write(record.SREF);
      w.ascii(record.SNAME, ref.structure);
      if (ref.mirror || ref.angle || ref.magnification !== undefined) {
        w.write(record.STRANS, type.bitArray, new Uint8Array([ref.mirror ? 0x80 : 0, 0]));
        if (ref.magnification !== undefined) w.write(record.MAG, type.real8, gdsReal8(ref.magnification));
        if (ref.angle !== 0) w.write(record.ANGLE, type.real8, gdsReal8(ref.angle));
      }
      w.xy([ref]);
      w.write(record.ENDEL);
    }
    w.write(record.ENDSTR);
  }
  w.write(record.ENDLIB);
  return w.result();
}
