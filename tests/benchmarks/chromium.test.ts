import { describe, expect, it } from "vitest";

import { requiresRuntime } from "./chromium.js";

/** One value read as not CI, one whose case differs from the listed value, and one CI value. */
const CI_VALUES = [
  { ci: undefined, isCi: false },
  { ci: "FALSE", isCi: false },
  { ci: "true", isCi: true },
];

describe("requiresRuntime", () => {
  it("runs the case wherever the runtime is installed", () => {
    expect(requiresRuntime(true, undefined)).toBe(true);
  });

  it.each(CI_VALUES)("without the runtime, with CI=$ci, runs the case: $isCi", ({ ci, isCi }) => {
    expect(requiresRuntime(false, ci)).toBe(isCi);
  });
});
