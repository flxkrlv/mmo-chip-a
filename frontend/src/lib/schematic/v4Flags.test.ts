import { expect, test } from "vitest";
import {
  envDefaultExperimentalV4,
  envDefaultSeparateIndependentGroups,
} from "./v4Flags";

test("v4 env flags parse explicit truthy values and default false", () => {
  for (const raw of ["1", "true", "TRUE", " on ", "yes"]) {
    expect(
      envDefaultExperimentalV4({ VITE_MMO_DEFAULT_EXPERIMENTAL_V4: raw }),
    ).toBe(true);
    expect(
      envDefaultSeparateIndependentGroups({
        VITE_MMO_DEFAULT_SEPARATE_INDEPENDENT_GROUPS: raw,
      }),
    ).toBe(true);
  }
  for (const raw of ["", "0", "false", "off", "no", "bogus"]) {
    expect(
      envDefaultExperimentalV4({ VITE_MMO_DEFAULT_EXPERIMENTAL_V4: raw }),
    ).toBe(false);
    expect(
      envDefaultSeparateIndependentGroups({
        VITE_MMO_DEFAULT_SEPARATE_INDEPENDENT_GROUPS: raw,
      }),
    ).toBe(false);
  }
  expect(envDefaultExperimentalV4({})).toBe(false);
  expect(envDefaultSeparateIndependentGroups({})).toBe(false);
});
