/**
 * bindings.ts — build exporter-confirmed primitive bindings between the
 * extracted analog devices and the derived `.op` deck.
 *
 * The derived deck can wrap a flat DUT in a subcircuit (Xchip / Xdut) and can
 * instantiate selected subcircuits through a generated testbench (X1.X2...).
 * Paths are therefore never guessed from device names alone: they come from
 * the same hierarchy parser used by node mapping. Ambiguous or incomplete
 * matches are dropped, never bound to a best guess.
 */

import type { AnalogDevice } from "shared";
import type { DeviceGeometryBJT, DeviceGeometryMOS } from "shared";
import { buildHierarchyNodeMap } from "./nodeMapping";
import { bindPrimitive, type PrimitiveBinding } from "./regions";

export interface PrimitiveBindingDiagnostic {
  deviceKey: string;
  reason: string;
}

export interface BuildPrimitiveBindingsInput {
  /** Derived `.op` deck (actual wrapped/labelled netlist). */
  deck: string;
  /** Die-wide extracted analog devices (with stable instance names). */
  devices: AnalogDevice[];
  /** Devices belonging to the selected DUT scope, when scoped. */
  selectedDeviceNames?: string[];
}

export interface BuildPrimitiveBindingsResult {
  bindings: PrimitiveBinding[];
  diagnostics: PrimitiveBindingDiagnostic[];
}

interface DeckPrimitive {
  path: string;
  leaf: string;
  letter: "m" | "q";
  model: string;
  tokens: string[];
}

function exporterModel(device: AnalogDevice): string {
  if (device.modelName) return device.modelName;
  if (device.kind === "bjt_npn") return "npn";
  if (device.kind === "bjt_pnp") return "pnp";
  return "cmos";
}

function polarityOf(device: AnalogDevice): PrimitiveBinding["polarity"] | undefined {
  if (device.kind === "mos") {
    const type = (device.geometry as DeviceGeometryMOS | undefined)?.mosType;
    if (type === "nmos" || type === "pmos") return type;
    return undefined;
  }
  if (device.kind === "bjt_npn") return "npn";
  if (device.kind === "bjt_pnp") return "pnp";
  return undefined;
}

export function buildPrimitiveBindings(
  input: BuildPrimitiveBindingsInput,
): BuildPrimitiveBindingsResult {
  const primitives: DeckPrimitive[] = [];
  buildHierarchyNodeMap(input.deck, (path, tokens) => {
    const first = tokens[0] ?? "";
    const letter = first.charAt(0).toLowerCase();
    if (letter !== "m" && letter !== "q") return;
    const modelIndex = letter === "m" ? 5 : 4;
    const model = tokens[modelIndex];
    if (!model || model.includes("=")) return;
    primitives.push({
      path: path.toLowerCase(),
      leaf: first.toLowerCase(),
      letter,
      model: model.toLowerCase(),
      tokens,
    });
  });

  const diagnostics: PrimitiveBindingDiagnostic[] = [];
  const selected = new Set(
    (input.selectedDeviceNames ?? []).map((name) => String(name ?? "").trim().toLowerCase()).filter(Boolean),
  );
  const candidates = (input.devices ?? [])
    .filter((device) => device.kind === "mos" || device.kind === "bjt_npn" || device.kind === "bjt_pnp")
    .filter((device) => {
      if (selected.size === 0) return true;
      const key = (device.instanceName ?? device.id).toLowerCase();
      return selected.has(key);
    });

  const bindings: PrimitiveBinding[] = [];
  const seenPaths = new Set<string>();
  const usedPrimitives = new Map<string, string[]>();
  for (const primitive of primitives) {
    const list = usedPrimitives.get(primitive.leaf) ?? [];
    list.push(primitive.path);
    usedPrimitives.set(primitive.leaf, list);
  }

  for (const device of candidates) {
    const deviceKey = device.instanceName ?? device.id;
    const leaf = deviceKey.toLowerCase();
    const polarity = polarityOf(device);
    if (!polarity) {
      diagnostics.push({ deviceKey, reason: "Unknown device polarity; not bound." });
      continue;
    }
    const letter = device.kind === "mos" ? "m" : "q";
    const model = exporterModel(device);
    const matchingDevices = candidates.filter((candidate) => {
      const key = (candidate.instanceName ?? candidate.id).toLowerCase();
      return key === leaf && candidate.kind === device.kind
        && exporterModel(candidate).toLowerCase() === model.toLowerCase();
    });
    const matchingPrimitives = primitives.filter((primitive) =>
      primitive.leaf === leaf && primitive.letter === letter
      && primitive.model === model.toLowerCase());
    if (matchingDevices.length !== 1 || matchingPrimitives.length !== 1) {
      const paths = usedPrimitives.get(leaf) ?? [];
      if (paths.length > 0 || matchingPrimitives.length > 0) {
        diagnostics.push({
          deviceKey,
          reason: matchingPrimitives.length > 1 || (paths.length > 1 && matchingDevices.length <= 1)
            ? `Ambiguous deck path (${matchingPrimitives.map((p) => p.path).join(", ") || paths.join(", ")}); not bound.`
            : "Deck primitive/model mismatch; not bound.",
        });
      }
      continue;
    }
    const primitive = matchingPrimitives[0];
    if (seenPaths.has(primitive.path)) {
      diagnostics.push({ deviceKey, reason: `Deck path ${primitive.path} already bound; duplicate ignored.` });
      continue;
    }
    const parent = primitive.path.includes(".")
      ? primitive.path.slice(0, primitive.path.lastIndexOf("."))
      : "";
    const binding = bindPrimitive(device, parent, model, polarity);
    if (binding.netIds.some((id) => !Number.isInteger(id) || id < 0)) {
      diagnostics.push({ deviceKey, reason: "Missing or invalid terminal net ID; not bound." });
      continue;
    }
    // Exporter terminal order check: MOS DGSB / BJT CBE must be complete.
    const expectedPins = letter === "m" ? 4 : 3;
    if (binding.netIds.length !== expectedPins) {
      diagnostics.push({ deviceKey, reason: "Incomplete terminal set; not bound." });
      continue;
    }
    seenPaths.add(primitive.path);
    bindings.push(binding);
  }

  bindings.sort((a, b) => a.path.localeCompare(b.path, "en"));
  diagnostics.sort((a, b) => `${a.deviceKey}|${a.reason}`.localeCompare(`${b.deviceKey}|${b.reason}`, "en"));
  return { bindings, diagnostics };
}

/** Expose exporter polarity/type helper for tests and diagnostics. */
export function primitivePolarityOf(device: AnalogDevice): PrimitiveBinding["polarity"] | undefined {
  return polarityOf(device);
}

export type { DeviceGeometryMOS, DeviceGeometryBJT };
