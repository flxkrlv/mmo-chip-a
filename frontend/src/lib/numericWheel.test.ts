import { describe, expect, test } from "vitest";
import { nextWheelValue } from "./numericWheel";

describe("nextWheelValue", () => {
  test("steps up on negative delta and down on positive delta", () => {
    expect(nextWheelValue(10, 1, 1, -Infinity, Infinity)).toBe(11);
    expect(nextWheelValue(10, 1, -1, -Infinity, Infinity)).toBe(9);
    expect(nextWheelValue(1, 0.5, 1, 0.5, 50)).toBe(1.5);
  });

  test("clamps to min and max", () => {
    expect(nextWheelValue(0.5, 0.5, -1, 0.5, 50)).toBe(0.5);
    expect(nextWheelValue(50, 0.5, 1, 0.5, 50)).toBe(50);
    expect(nextWheelValue(0.6, 0.5, -1, 0.5, 50)).toBe(0.5);
  });

  test("rounds float noise to six decimals", () => {
    expect(nextWheelValue(0.1, 0.2, 1, -Infinity, Infinity)).toBe(0.3);
    expect(nextWheelValue(0.3, 0.1, -1, -Infinity, Infinity)).toBe(0.2);
  });
});
