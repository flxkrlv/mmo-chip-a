import { expect, test } from "vitest";
import {
  CUSTOM_ANALOG_SKIN,
  NETLIST2SVG_DISPLAY_CLASSES,
  NETLIST2SVG_EXPORT_BACKGROUND,
  NETLIST2SVG_EXPORT_CLASS,
  NETLIST2SVG_EXPORT_STYLE,
  POWER_COLORS,
  buildDisplaySkin,
  buildSkin,
  displaySvgClass
} from "./netlist2svgSkin";

test("NetlistDraw skin carries both display variants and fixed power colors", () => {
  expect(CUSTOM_ANALOG_SKIN).toContain(".n2s-svg");
  expect(CUSTOM_ANALOG_SKIN).toContain(".n2s-light");
  expect(CUSTOM_ANALOG_SKIN).toContain("#ff3344");
  expect(CUSTOM_ANALOG_SKIN).toContain("#3388ff");
  expect(CUSTOM_ANALOG_SKIN).toContain("#cc2233");
  expect(CUSTOM_ANALOG_SKIN).toContain("#2266cc");
  // Static skin markup: electrical colors never interpolate workspace tokens.
  expect(CUSTOM_ANALOG_SKIN).not.toContain("var(--");
  expect(POWER_COLORS).toEqual({ vdd: "#ff3344", gnd: "#3388ff" });
});

test("display class selection is deterministic and export always uses the light skin", () => {
  expect(displaySvgClass("dark")).toBe("n2s-svg");
  expect(displaySvgClass("light")).toBe("n2s-light");
  expect(NETLIST2SVG_DISPLAY_CLASSES).toEqual({ dark: "n2s-svg", light: "n2s-light" });
  expect(NETLIST2SVG_EXPORT_CLASS).toBe("n2s-light");
  expect(NETLIST2SVG_EXPORT_BACKGROUND).toBe("#ffffff");
  expect(NETLIST2SVG_EXPORT_STYLE).toContain(".n2s-light");
  expect(NETLIST2SVG_EXPORT_STYLE).not.toContain(".n2s-svg");
  // Export class is independent of the active display mode.
  expect(displaySvgClass("dark")).not.toBe(NETLIST2SVG_EXPORT_CLASS);
});

test("display skin depends only on layout options, not the workspace theme", () => {
  const skin = buildDisplaySkin("BRANDES_KOEPF", "DOWN", 2);
  expect(skin).toBe(buildSkin("BRANDES_KOEPF", "DOWN", 2));
  expect(buildDisplaySkin()).toBe(buildSkin());
  expect(buildDisplaySkin("BRANDES_KOEPF", "RIGHT", 2)).toContain(
    'org.eclipse.elk.direction="RIGHT"'
  );
  expect(buildDisplaySkin("BRANDES_KOEPF", "DOWN", 2)).toContain(
    'org.eclipse.elk.direction="DOWN"'
  );
  expect(buildDisplaySkin("INTERACTIVE", "RIGHT", 4)).toBe(
    buildDisplaySkin("INTERACTIVE", "RIGHT", 4)
  );
});
