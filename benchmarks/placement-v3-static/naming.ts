import path from "node:path";

/** URL/file-safe identifier. Inputs are ASCII ids from the manifest/fixtures. */
export function fileId(id: string): string {
  return String(id)
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 120) || "item";
}

/** Source copy name preserving the input extension (sp/cir/scs). */
export function sourceFileName(id: string, source: string): string {
  const ext = path.extname(source.split("?")[0]).replace(/^\./, "") || "txt";
  return `${fileId(id)}.${ext.replace(/[^a-zA-Z0-9]+/g, "") || "txt"}`;
}

export function schemaHref(id: string, base = ""): string {
  return `${base}pages/${fileId(id)}.html`;
}

export function wideHref(id: string, base = ""): string {
  return `${base}wide/${fileId(id)}.html`;
}

export function detailHref(id: string, base = ""): string {
  return `${base}details/${fileId(id)}.html`;
}

export function sourceHref(item: { id: string; sourceFile: string }, base = ""): string {
  return `${base}sources/${sourceFileName(item.id, item.sourceFile)}`;
}

export function jsonHref(id: string, base = ""): string {
  return `${base}json/${fileId(id)}.json`;
}

export function svgHref(id: string, modeId: string, base = ""): string {
  return `${base}svg/${fileId(id)}/${fileId(modeId)}.svg`;
}

export function svgWritePath(id: string, modeId: string): string {
  return `svg/${fileId(id)}/${fileId(modeId)}.svg`;
}
