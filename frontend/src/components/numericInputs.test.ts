import { describe, expect, test } from "vitest";
import {
  isNumberFieldDraft,
  parseNumberFieldDraft
} from "./NumberField";
import {
  clampNumericValue,
  isNumericInputDraft,
  parseNumericInputDraft
} from "./NumericInput";

describe("NumberField draft helpers", () => {
  test("accepts intermediate negative and decimal drafts", () => {
    expect(isNumberFieldDraft("-")).toBe(true);
    expect(isNumberFieldDraft("-1")).toBe(true);
    expect(isNumberFieldDraft("1.")).toBe(true);
    expect(isNumberFieldDraft("0.5")).toBe(true);
    expect(isNumberFieldDraft("")).toBe(true);
  });

  test("rejects letters and a second decimal separator", () => {
    expect(isNumberFieldDraft("1e")).toBe(false);
    expect(isNumberFieldDraft("1.2.3")).toBe(false);
    expect(isNumberFieldDraft("1,5")).toBe(false);
    expect(isNumberFieldDraft(" 2")).toBe(false);
  });

  test("returns null for incomplete drafts instead of emitting values", () => {
    expect(parseNumberFieldDraft("")).toBeNull();
    expect(parseNumberFieldDraft("-")).toBeNull();
    expect(parseNumberFieldDraft(".")).toBeNull();
    expect(parseNumberFieldDraft("nope")).toBeNull();
  });

  test("parses values and clamps to min/max", () => {
    expect(parseNumberFieldDraft("1.")).toBe(1);
    expect(parseNumberFieldDraft("-1.5")).toBe(-1.5);
    expect(parseNumberFieldDraft(" 2.25 ")).toBe(2.25);
    expect(parseNumberFieldDraft("0", 0.5, 50)).toBe(0.5);
    expect(parseNumberFieldDraft("99", 0.5, 50)).toBe(50);
  });
});

describe("NumericInput draft helpers", () => {
  test("accepts dot and comma decimal drafts", () => {
    expect(isNumericInputDraft("0.5")).toBe(true);
    expect(isNumericInputDraft("0,5")).toBe(true);
    expect(isNumericInputDraft("-")).toBe(true);
    expect(isNumericInputDraft("-1,")).toBe(true);
    expect(isNumericInputDraft("1.2.3")).toBe(false);
    expect(isNumericInputDraft("abc")).toBe(false);
  });

  test("parses comma decimals and ignores incomplete drafts", () => {
    expect(parseNumericInputDraft("0,5")).toBe(0.5);
    expect(parseNumericInputDraft("1.")).toBe(1);
    expect(parseNumericInputDraft(" -2 ")).toBe(-2);
    expect(parseNumericInputDraft("")).toBeNull();
    expect(parseNumericInputDraft("-")).toBeNull();
    expect(parseNumericInputDraft(".")).toBeNull();
    expect(parseNumericInputDraft(",")).toBeNull();
  });

  test("clamps finite numbers to the configured range", () => {
    expect(clampNumericValue(0, 0.5, 50)).toBe(0.5);
    expect(clampNumericValue(100, 0.5, 50)).toBe(50);
    expect(clampNumericValue(12.5, 0.5, 50)).toBe(12.5);
    expect(clampNumericValue(-3)).toBe(-3);
  });
});
