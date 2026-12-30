import type { LayoutOptions } from "netlistdraw";

export interface ModeSpec {
  id: string;
  label: string;
  short: string;
  options: LayoutOptions;
}

/**
 * The shared main comparison: same semantic engine, OP Off, continuous rails,
 * same skin/scene/render defaults for Legacy, v2 Analog and v3 Analog.
 * Legacy is the old semantic path without layoutShape in the pinned build.
 */
export const MAIN_MODE_SPECS: readonly ModeSpec[] = [
  {
    id: "legacy",
    label: "Legacy (semantic, OP Off, continuous rails)",
    short: "Legacy",
    options: { engine: "semantic", rails: "continuous" },
  },
  {
    id: "v2-analog",
    label: "v2 Analog (semantic, OP Off, continuous rails)",
    short: "v2 Analog",
    options: {
      engine: "semantic",
      layoutShape: "analog",
      placementVersion: "v2",
      rails: "continuous",
    },
  },
  {
    id: "v3-analog",
    label: "v3 Analog (semantic, OP Off, continuous rails)",
    short: "v3 Analog",
    options: {
      engine: "semantic",
      layoutShape: "analog",
      placementVersion: "v3",
      rails: "continuous",
    },
  },
];

export const AS_IN_DEMO_ID = "as-in-demo";
export const AS_IN_DEMO_LABEL = "As in demo (Auto engine/rails, OP Off, strategy BRANDES_KOEPF, DOWN, compaction 2, spacing 50, favorStraight, cells, hierarchy preserved)";

/** Exact option set used by apps/web/src/App.tsx generate() with default controls. */
export const AS_IN_DEMO_LAYOUT: LayoutOptions = {
  engine: "auto",
  rails: "auto",
  strategy: "BRANDES_KOEPF",
  direction: "DOWN",
  compaction: 2,
  nodeNode: 50,
  betweenLayers: 50,
  edgeEdge: 50,
  edgeNode: 50,
  favorStraightEdges: true,
};

export const RENDER_OPTIONS = {
  theme: "light" as const,
  padding: 24,
  labelFontSize: 10,
  valueFontSize: 9,
};

export const SHAPE_DETAIL_SPECS = [
  { id: "v3-analog-shape", label: "v3 Analog (OP Off, continuous rails)", shape: "analog" as const },
  { id: "v3-compact-shape", label: "v3 Compact (OP Off, continuous rails)", shape: "compact" as const },
  { id: "v3-wide-shape", label: "v3 Wide (OP Off, continuous rails)", shape: "wide" as const },
];

export const RAIL_DETAIL_SPECS = [
  { id: "v3-rails-global", label: "v3 Analog / Global rails", rails: "continuous" as const },
  { id: "v3-rails-distributed", label: "v3 Analog / Distributed rails", rails: "distributed" as const },
  { id: "v3-rails-auto", label: "v3 Analog / Auto rails", rails: "auto" as const },
];

export const OP_DETAIL_SPECS = [
  { id: "op-off", label: "v3 Analog / OP Off", op: "off" as const },
  { id: "op-low", label: "v3 Analog / OP Low", op: "low" as const },
  { id: "op-balanced", label: "v3 Analog / OP Balanced", op: "balanced" as const },
  { id: "op-high", label: "v3 Analog / OP High", op: "high" as const },
];
