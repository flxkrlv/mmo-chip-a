import type { ResolvedGdsLayer } from "./gdsLayerMap";

/** Escape names for XML 1.0, omitting control characters XML cannot store. */
function escapeXml(value: string): string {
  return value
    .replace(/[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

export function writeLyp(layers: readonly ResolvedGdsLayer[]): string {
  const rows = layers.map((layer) => [
    "  <properties>",
    `    <frame-color>${layer.frame}</frame-color>`,
    `    <fill-color>${layer.fill}</fill-color>`,
    "    <dither-pattern>I0</dither-pattern>",
    "    <valid>true</valid>",
    `    <visible>${layer.visible}</visible>`,
    "    <transparent>false</transparent>",
    "    <width>1</width>",
    `    <name>${escapeXml(layer.name)}</name>`,
    `    <source>${layer.layer}/${layer.datatype}@1</source>`,
    "  </properties>"
  ].join("\n"));
  return ['<?xml version="1.0" encoding="UTF-8"?>', "<layer-properties>", ...rows, "</layer-properties>", ""].join("\n");
}
