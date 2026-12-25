import {
  applyTransform, identityTransform, invertTransform, normalizeStitchConfig, STITCH_MAX_EDGE,
  type WorkspaceSource, type WorkspaceStitchConfig, type WorkspaceStitchItem, type WorkspaceTransform
} from "shared/imageWorkspace";

export function newStitchConfig() {
  return normalizeStitchConfig({ layout: "manual", fullResolution: true, outputMaxEdge: STITCH_MAX_EDGE, featherPx: 768 });
}

type GridResult = { ok: true; items: WorkspaceStitchItem[] }
  | { ok: false; error: "badPattern" | "unmatchedName" | "duplicateCell"; name?: string };

// Only the two coordinate tokens are special. Escape the rest of the filename
// so punctuation is literal and arbitrary regular expressions cannot run.
export function gridItems(sources: WorkspaceSource[], config: WorkspaceStitchConfig, byName: boolean): GridResult {
  const pattern = (config.pattern ?? "").trim().replace(/\.(tiff?|png|jpe?g|webp|qoi|bmp)$/i, "");
  const tokens = pattern.match(/\{(?:r+|c+|row|col)\}/g) ?? [];
  const columns = config.columns ?? 4;
  const names = sources.map(s => s.originalFilename || s.name);
  let matcher: RegExp | undefined;
  if (byName) {
    if (tokens.length !== 2 || tokens[0][1] === tokens[1][1]) return { ok: false, error: "badPattern" };
    const adjacent = pattern.includes(tokens.join(""));
    const escaped = pattern.split(/\{(?:r+|c+|row|col)\}/g).map(s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const digits = tokens.map(token => {
      const length = token.length - 2;
      if (token === "{row}" || token === "{col}" || (!adjacent && length === 1)) return "(\\d{1,8})";
      return `(\\d{${length}})`;
    });
    matcher = new RegExp(`^${escaped[0]}${digits[0]}${escaped[1]}${digits[1]}${escaped[2]}$`, "i");
  }
  const cells: { row: number; col: number }[] = [];
  for (let i = 0; i < sources.length; i++) {
    let row = Math.floor(i / columns), col = i % columns;
    if (matcher) {
      const match = matcher.exec(names[i].replace(/\.(tiff?|png|jpe?g|webp|qoi|bmp)$/i, ""));
      if (!match) return { ok: false, error: "unmatchedName", name: names[i] };
      const rowFirst = tokens[0]?.[1] === "r";
      row = Number(match[rowFirst ? 1 : 2]);
      col = Number(match[rowFirst ? 2 : 1]);
      if (cells.some(c => c.row === row && c.col === col)) return { ok: false, error: "duplicateCell", name: names[i] };
    }
    cells.push({ row, col });
  }
  const minRow = Math.min(...cells.map(c => c.row)), minCol = Math.min(...cells.map(c => c.col));
  const stepX = Math.max(...sources.map(s => s.width ?? 1)) * (1 - (config.overlapX ?? 0) / 100);
  const stepY = Math.max(...sources.map(s => s.height ?? 1)) * (1 - (config.overlapY ?? 0) / 100);
  return { ok: true, items: sources.map((s, i) => ({
    sourceId: s.id,
    transform: {
      ...identityTransform(),
      dx: Math.round((cells[i].col - minCol) * stepX),
      dy: Math.round((cells[i].row - minRow) * stepY)
    }
  })) };
}

/** Render and hit-test in stable world coordinates. Cropping to the output
 * origin while dragging a leftmost/topmost tile would move every other tile. */
export function stitchHit(
  placements: { sourceId: string; transform: WorkspaceTransform }[],
  sources: WorkspaceSource[],
  point: { x: number; y: number },
  selected: string | null
) {
  const hits = placements.filter(p => {
    const source = sources.find(s => s.id === p.sourceId);
    const local = applyTransform(point, invertTransform(p.transform));
    return local.x >= 0 && local.y >= 0 && local.x < (source?.width ?? 0) && local.y < (source?.height ?? 0);
  });
  return hits.find(p => p.sourceId === selected) ?? hits[hits.length - 1];
}
