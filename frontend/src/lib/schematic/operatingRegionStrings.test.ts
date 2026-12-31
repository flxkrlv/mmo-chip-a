import { describe, expect, test } from "vitest";
import { translate } from "../../i18n";
import type { TFunction } from "../../i18n/useI18n";
import { buildOperatingRegionStrings } from "./operatingRegionStrings";

const tFor = (language: "en" | "ru"): TFunction => (key, params) =>
  translate(language, key, params);

const collectStrings = (strings: ReturnType<typeof buildOperatingRegionStrings>): string[] => {
  const out: string[] = [];
  const visit = (value: unknown, keys: string[]) => {
    if (typeof value === "string") {
      out.push(value);
    } else if (value && typeof value === "object") {
      for (const [key, child] of Object.entries(value)) visit(child, [...keys, key]);
    }
  };
  visit(strings, []);
  return out;
};

describe("buildOperatingRegionStrings", () => {
  test("maps every visible string from EN and RU dictionaries without missing keys", () => {
    for (const language of ["en", "ru"] as const) {
      const strings = buildOperatingRegionStrings(tFor(language));
      for (const family of ["mos", "bjt"] as const) {
        for (const code of ["0", "1", "2", "3", "4", "?"]) {
          const info = strings.codes[family][code];
          expect(info, `${language}:${family}:${code}`).toBeTruthy();
          expect(info.name.length).toBeGreaterThan(0);
          expect(info.description.length).toBeGreaterThan(0);
        }
      }
      for (const contact of ["D", "G", "S", "B", "C", "E"]) {
        expect(strings.contactNames[contact]).toBeTruthy();
      }
      for (const param of ["id", "ic", "ib", "von", "vdsat", "gm", "gds", "gpi", "gmu", "vbe", "vbc", "temperatureK"]) {
        expect(strings.paramNames[param]).toBeTruthy();
      }
      for (const value of collectStrings(strings)) {
        expect(value, "unresolved i18n key").not.toMatch(/operatingPoint:/);
      }
    }
  });

  test("keeps MOS and BJT meanings distinct and localized", () => {
    const en = buildOperatingRegionStrings(tFor("en"));
    const ru = buildOperatingRegionStrings(tFor("ru"));
    expect(en.codes.mos["1"].name).toBe("Linear / triode");
    expect(en.codes.mos["3"].name).toBe("Weak inversion");
    expect(en.codes.bjt["1"].name).toBe("Forward active");
    expect(en.codes.bjt["3"].name).toBe("Reverse active");
    expect(en.sourceLabels["model-derived"]).toBe("model-derived");
    expect(ru.codes.bjt["1"].name).not.toBe(en.codes.bjt["1"].name);
    expect(ru.codes.mos["2"].name).not.toBe(en.codes.mos["2"].name);
    expect(ru.cutoffNote).not.toBe(en.cutoffNote);
    expect(ru.breakdownWarning).not.toBe(en.breakdownWarning);
    // Red accent / breakdown wording must remain separate concepts.
    expect(en.cutoffNote.toLowerCase()).toContain("cutoff");
    expect(en.breakdownWarning.toLowerCase()).toContain("breakdown");
  });
});
