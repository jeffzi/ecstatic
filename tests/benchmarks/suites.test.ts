import { getStorage, type Storage, type World } from "ecstatic";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { bgArch, Position } from "../../benchmarks/archetypes.js";
import {
  DEFAULT_N,
  GenerationError,
  makeThroughputWorld,
  parseGeneration,
} from "../../benchmarks/helpers.js";
import { entityGen } from "../../src/ecstatic/entity-id.js";
import { liveValues } from "./fixtures.js";

/** A generation above 1, low enough that aging a slot twice gives another generation. */
const SELECTED_GENERATION = 3;

/** The benchmark helpers and the runtime they build worlds with, from one module graph. */
interface GenerationModules {
  helpers: typeof import("../../benchmarks/helpers.js");
  runtime: typeof import("ecstatic");
}

/** Imports fresh benchmark helpers compiled for `SELECTED_GENERATION`, until the test ends. */
async function importAtSelectedGeneration(): Promise<GenerationModules> {
  vi.resetModules();
  vi.doMock("../../benchmarks/generation.js", () => ({ GENERATION: SELECTED_GENERATION }));
  onTestFinished(() => {
    vi.doUnmock("../../benchmarks/generation.js");
    vi.resetModules();
  });
  return {
    helpers: await import("../../benchmarks/helpers.js"),
    runtime: await import("ecstatic"),
  };
}

/** The number of live entities at each generation in `storage`. */
function generationCounts(storage: Storage): Record<number, number> {
  return countGenerations(storage.entities.slice(0, storage.n));
}

/** The number of `ids` at each generation. */
function countGenerations(ids: Iterable<number>): Record<number, number> {
  const counts: Record<number, number> = {};
  for (const id of ids) {
    const generation = entityGen(id);
    counts[generation] = (counts[generation] ?? 0) + 1;
  }
  return counts;
}

describe("makeThroughputWorld", () => {
  it("builds a tracked storage of DEFAULT_N entities in a world with no background population", () => {
    const { world, trackedStorage } = makeThroughputWorld();

    expect(liveValues(trackedStorage, Position, "x")).toStrictEqual(
      Array.from({ length: DEFAULT_N }, (_, row) => row + 1),
    );
    expect(getStorage(world, bgArch).n).toBe(0);
  });
});

describe("a world built at a generation above 1", () => {
  const measuredWorlds: {
    name: string;
    build: (helpers: GenerationModules["helpers"]) => World;
    populations: number[];
  }[] = [
    {
      name: "makeFrameWorld",
      build: (helpers) => helpers.makeFrameWorld().world,
      populations: Array.from({ length: 9 }, () => DEFAULT_N),
    },
    {
      name: "makeBareWorld",
      build: (helpers) => helpers.makeBareWorld(bgArch).world,
      populations: [DEFAULT_N],
    },
    {
      name: "makeQueryWorld",
      build: (helpers) => helpers.makeQueryWorld(20).world,
      populations: Array.from({ length: 20 }, () => DEFAULT_N / 20),
    },
  ];

  it.each(measuredWorlds)(
    "holds every entity of every $name storage at that generation",
    async ({ build, populations }) => {
      const { helpers } = await importAtSelectedGeneration();

      const world = build(helpers);

      expect([...world.storages.values()].map(generationCounts)).toStrictEqual(
        populations.map((n) => ({ [SELECTED_GENERATION]: n })),
      );
    },
  );

  it("holds benchCreateWorld's tracked entities at that generation over a background at 1", async () => {
    const { helpers } = await importAtSelectedGeneration();

    const { world } = helpers.benchCreateWorld();

    expect([...world.storages.values()].map(generationCounts)).toStrictEqual([
      { [SELECTED_GENERATION]: DEFAULT_N },
      { 1: 4 * DEFAULT_N },
    ]);
  });

  it.each([
    ...measuredWorlds,
    {
      name: "benchCreateWorld",
      build: (helpers: GenerationModules["helpers"]) => helpers.benchCreateWorld().world,
    },
  ])("leaves DEFAULT_N free slots at that generation in $name's world", async ({ build }) => {
    const { helpers, runtime } = await importAtSelectedGeneration();
    const [storage] = build(helpers).storages.values();
    if (storage === undefined) throw new Error("the world holds no storage");

    const spawned = Array.from({ length: DEFAULT_N + 1 }, () => runtime.spawn(storage));

    expect(countGenerations(spawned)).toStrictEqual({ [SELECTED_GENERATION]: DEFAULT_N, 1: 1 });
  });
});

describe("parseGeneration", () => {
  it("returns generation 1 when the variable is unset", () => {
    const generation = parseGeneration(undefined);

    expect(generation).toBe(1);
  });

  const validCases: { raw: string; expected: number }[] = [
    { raw: "1", expected: 1 },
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
      { label: "digits with trailing junk", raw: "131x" },
    ];

    it.each(invalidCases)("throws GenerationError for $label", ({ raw }) => {
      expect(() => parseGeneration(raw)).toThrow(GenerationError);
    });

    it("names the value it rejects", () => {
      expect(() => parseGeneration("banana")).toThrow('"banana"');
    });
  });
});
