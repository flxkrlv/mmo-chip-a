import { isGdsLayerNumber } from "./gdsWriter";

export interface GdsSourceLayer {
  id: string;
  name: string;
  color: string;
  count: number;
}

export interface GdsLayerMapping {
  source: string;
  name: string;
  layer: number | null;
  datatype: number | null;
  fill: string;
  frame: string;
  visible: boolean;
  excluded: boolean;
}

export interface GdsLayerMap {
  version: 1;
  name: string;
  /** Array order is the KLayout display order. */
  layers: GdsLayerMapping[];
}

export interface ResolvedGdsLayer extends GdsLayerMapping {
  layer: number;
  datatype: number;
}

export const isGdsColor = (value: string): boolean => /^#[0-9a-f]{6}$/i.test(value);

export function withGdsSources(profile: GdsLayerMap, sources: readonly GdsSourceLayer[]): GdsLayerMap {
  const known = new Set(profile.layers.map((row) => row.source));
  const missing = sources.filter((source) => !known.has(source.id));
  return {
    ...profile,
    layers: [...profile.layers, ...missing.map((source): GdsLayerMapping => ({
      source: source.id,
      name: source.name,
      layer: null,
      datatype: 0,
      fill: source.color,
      frame: source.color,
      visible: true,
      excluded: false
    }))]
  };
}

export function readGdsLayerMap(text: string): GdsLayerMap {
  const data: unknown = JSON.parse(text);
  if (!data || typeof data !== "object") throw new Error("Invalid Layer Map document");
  const { version, name, layers } = data as Partial<GdsLayerMap>;
  if (version !== 1 || typeof name !== "string" || !name.trim() || !Array.isArray(layers)) {
    throw new Error("Expected a version 1 Layer Map with a name and a list of layers");
  }
  const sources = new Set<string>();
  const rows = layers.map((row): GdsLayerMapping => {
    if (!row || typeof row.source !== "string" || !row.source.trim() || sources.has(row.source) ||
        typeof row.name !== "string" || !row.name.trim() ||
        (row.layer !== null && !isGdsLayerNumber(row.layer)) ||
        (row.datatype !== null && !isGdsLayerNumber(row.datatype)) ||
        typeof row.fill !== "string" || !isGdsColor(row.fill) ||
        typeof row.frame !== "string" || !isGdsColor(row.frame) ||
        typeof row.visible !== "boolean" || typeof row.excluded !== "boolean") {
      throw new Error("Layer Map contains an invalid or duplicate source row");
    }
    sources.add(row.source);
    const { source, name, layer, datatype, fill, frame, visible, excluded } = row;
    return { source, name, layer, datatype, fill, frame, visible, excluded };
  });
  return { version, name: name.trim(), layers: rows };
}

export function resolveGdsLayerMap(profile: GdsLayerMap, sources: readonly GdsSourceLayer[]) {
  const used = new Map(sources.map((source) => [source.id, source.name]));
  const seen = new Set<string>();
  const rows: ResolvedGdsLayer[] = [];
  const errors: string[] = [];
  const targets = new Map<string, string[]>();
  for (const row of profile.layers) {
    if (!used.has(row.source)) continue;
    const source = used.get(row.source)!;
    if (seen.has(row.source)) {
      errors.push(`${source}: duplicate source in Layer Map`);
      continue;
    }
    seen.add(row.source);
    if (row.excluded) continue;
    if (row.layer === null || row.datatype === null) {
      errors.push(`${source}: assign layer/datatype or exclude`);
    } else if (!isGdsLayerNumber(row.layer) || !isGdsLayerNumber(row.datatype)) {
      errors.push(`${source}: layer and datatype must be integers from 0 to 255`);
    } else if (!row.name.trim() || !isGdsColor(row.fill) || !isGdsColor(row.frame)) {
      errors.push(`${source}: enter a name and valid fill/frame colors`);
    } else {
      rows.push({ ...row, name: row.name.trim(), layer: row.layer, datatype: row.datatype });
      const target = `${row.layer}/${row.datatype}`;
      const names = targets.get(target);
      if (names) names.push(source);
      else targets.set(target, [source]);
    }
  }
  for (const [id, name] of used) {
    if (!seen.has(id)) errors.push(`${name}: assign layer/datatype or exclude`);
  }
  const conflicts = [...targets].filter(([, names]) => names.length > 1)
    .map(([target, names]) => `${target}: ${names.join(", ")}`);
  return { rows, errors, conflicts };
}
