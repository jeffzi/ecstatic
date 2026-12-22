import { getStorage } from "ecstatic";
import { describe, expect, it, vi } from "vitest";

import { bgArch, Position } from "../../benchmarks/archetypes.js";
import {
  DEFAULT_N,
  GenerationError,
  makeThroughputWorld,
  manualBench,
  parseGeneration,
  warmedBench,
} from "../../benchmarks/helpers.js";
import { entityGen } from "../../src/ecstatic/entity-id.js";
import { type BareWorldCtx, buildBareWorld, liveValues } from "./fixtures.js";

describe.each([
  { kind: "warmed", helper: warmedBench },
  { kind: "manual", helper: manualBench },
])("$kind benchmark", ({ helper }) => {
  it("hands repset the build as setup and the body as fn without calling either", () => {
    const calls: string[] = [];
    const build = (): BareWorldCtx => {
      calls.push("build");
      return buildBareWorld();
    };
    const body = (): void => {
      calls.push("body");
    };

    const benchmark = helper(build, body);

    expect({ setup: benchmark.setup, fn: benchmark.fn, calls }).toStrictEqual({
      setup: build,
      fn: body,
      calls: [],
    });
  });
});

describe("makeThroughputWorld", () => {
  it("builds a tracked storage of DEFAULT_N entities in a world with no background population", () => {
    const { world, trackedStorage } = makeThroughputWorld();

    expect(liveValues(trackedStorage, Position, "x")).toStrictEqual(
      Array.from({ length: DEFAULT_N }, (_, row) => row + 1),
    );
    expect(getStorage(world, bgArch).n).toBe(0);
  });

  it("builds every tracked id at generation 1 whatever BENCH_GENERATION holds", () => {
    vi.stubEnv("BENCH_GENERATION", "131");

    const { tracked } = makeThroughputWorld();

    expect(new Set(tracked.map((id) => entityGen(id)))).toStrictEqual(new Set([1]));
  });
});

describe("parseGeneration", () => {
  it("returns generation 1 when the variable is unset", () => {
    const generation = parseGeneration(undefined);

    expect(generation).toBe(1);
  });

  const validCases: { raw: string; expected: number }[] = [
    { raw: "1", expected: 1 },
    { raw: "2", expected: 2 },
    { raw: "131", expected: 131 },
    { raw: "1023", expected: 1023 },
  ];

  it.each(validCases)("reads $raw as generation $expected", ({ raw, expected }) => {
    const generation = parseGeneration(raw);

    expect(generation).toBe(expected);
  });

  describe("when the value is not an integer from 1 to 1023", () => {
    const invalidCases: { label: string; raw: string }[] = [
      { label: "an empty string", raw: "" },
      { label: "zero", raw: "0" },
      { label: "a negative integer", raw: "-3" },
      { label: "an integer above 1023", raw: "1024" },
      { label: "a non-integer", raw: "1.5" },
      { label: "non-numeric text", raw: "banana" },
      { label: "digits with trailing junk", raw: "131x" },
    ];

    it.each(invalidCases)("throws GenerationError for $label", ({ raw }) => {
      expect(() => parseGeneration(raw)).toThrow(GenerationError);
    });

    it.each(invalidCases)("names the variable and the value for $label", ({ raw }) => {
      const parse = (): number => parseGeneration(raw);

      expect(parse).toThrow("BENCH_GENERATION");
      expect(parse).toThrow(`"${raw}"`);
    });
  });
});
