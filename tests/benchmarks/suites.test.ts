import { getStorage, type Storage, type World } from "ecstatic";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { bgArch, Position } from "../../benchmarks/archetypes.js";
import { DEFAULT_N, makeThroughputWorld } from "../../benchmarks/worlds.js";
import { entityGen } from "../entity-generation.js";
import { liveValues } from "./fixtures.js";

/** A generation above 1, low enough that aging a slot twice gives another generation. */
const SELECTED_GENERATION = 3;

/** The world builders and the runtime they build worlds with, from one module graph. */
interface GenerationModules {
  worlds: typeof import("../../benchmarks/worlds.js");
  runtime: typeof import("ecstatic");
}

/** Imports fresh world builders compiled for `SELECTED_GENERATION`, until the test ends. */
async function importAtSelectedGeneration(): Promise<GenerationModules> {
  vi.resetModules();
  vi.doMock("../../benchmarks/generation.js", () => ({ GENERATION: SELECTED_GENERATION }));
  onTestFinished(() => {
    vi.doUnmock("../../benchmarks/generation.js");
    vi.resetModules();
  });
  return {
    worlds: await import("../../benchmarks/worlds.js"),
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
    build: (worlds: GenerationModules["worlds"]) => World;
    populations: number[];
  }[] = [
    {
      name: "makeFrameWorld",
      build: (worlds) => worlds.makeFrameWorld().world,
      populations: Array.from({ length: 9 }, () => DEFAULT_N),
    },
    {
      name: "makeBareWorld",
      build: (worlds) => worlds.makeBareWorld(bgArch).world,
      populations: [DEFAULT_N],
    },
    {
      name: "makeQueryWorld",
      build: (worlds) => worlds.makeQueryWorld(20).world,
      populations: Array.from({ length: 20 }, () => DEFAULT_N / 20),
    },
  ];

  it.each(measuredWorlds)(
    "holds every entity of every $name storage at that generation",
    async ({ build, populations }) => {
      const { worlds } = await importAtSelectedGeneration();

      const world = build(worlds);

      expect([...world.storages.values()].map(generationCounts)).toStrictEqual(
        populations.map((n) => ({ [SELECTED_GENERATION]: n })),
      );
    },
  );

  it("holds benchCreateWorld's tracked entities at that generation over a background at 1", async () => {
    const { worlds } = await importAtSelectedGeneration();

    const { world } = worlds.benchCreateWorld();

    expect([...world.storages.values()].map(generationCounts)).toStrictEqual([
      { [SELECTED_GENERATION]: DEFAULT_N },
      { 1: 4 * DEFAULT_N },
    ]);
  });

  it.each([
    ...measuredWorlds,
    {
      name: "benchCreateWorld",
      build: (worlds: GenerationModules["worlds"]) => worlds.benchCreateWorld().world,
    },
  ])("leaves DEFAULT_N free slots at that generation in $name's world", async ({ build }) => {
    const { worlds, runtime } = await importAtSelectedGeneration();
    const [storage] = build(worlds).storages.values();
    if (storage === undefined) throw new Error("the world holds no storage");

    const spawned = Array.from({ length: DEFAULT_N + 1 }, () => runtime.spawn(storage));

    expect(countGenerations(spawned)).toStrictEqual({ [SELECTED_GENERATION]: DEFAULT_N, 1: 1 });
  });
});
