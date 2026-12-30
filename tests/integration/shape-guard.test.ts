import { describe, expect, it } from "vitest";

import { DEBUG } from "../../src/ecstatic/index.js";
import { fixturePath, GOLDEN_FILE, loadFixtureExport } from "./fixture-corpus.js";

/** The shape the fixture's cast claims, as the guard keys it. */
const CLAIMED_KEY = "c16:DivergentClaimed{1:b=n}|";

/** The shape the fixture's storage has, as the guard keys it. */
const ACTUAL_KEY = "c13:DivergentReal{1:a=n}|";

type Visit = (rows: number, visited: number[]) => void;

/** Imports the fixture's golden against a fresh module registry and returns its `visit` function. */
async function loadCompiledVisit(): Promise<Visit> {
  const visit = await loadFixtureExport(fixturePath("divergent/lying-cast", GOLDEN_FILE), "visit");
  return (rows, visited) => {
    visit(rows, visited);
  };
}

describe("an each call compiled against a shape a cast lies about", () => {
  describe.runIf(DEBUG)("with DEBUG on", () => {
    it.each([0, 2])("throws the shape guard's error before any of %i rows runs", async (rows) => {
      const visit = await loadCompiledVisit();
      const visited: number[] = [];

      expect(() => {
        visit(rows, visited);
      }).toThrow(`ecstatic: shape guard expected ${CLAIMED_KEY}, got ${ACTUAL_KEY}`);
      expect(visited).toStrictEqual([]);
    });
  });

  describe.runIf(!DEBUG)("with NDEBUG set", () => {
    it("returns on an empty storage, the shape guard stripped", async () => {
      const visit = await loadCompiledVisit();

      expect(() => {
        visit(0, []);
      }).not.toThrow();
    });
  });
});

/** The shape the spawn fixture's iterated storage has, as the guard keys it. */
const SPOT_KEY = "c9:LyingSpot{1:x=n}|";

/** The shape the spawn fixture's casts to another component claim, as the guard keys it. */
const OTHER_KEY = "c10:LyingOther{1:y=n}|";

/** The shape the spawn fixture's casts to a same-named component with another field claim, as the guard keys it. */
const TWIN_KEY = "c9:LyingSpot{1:z=n}|";

/** What a walk of the spawn fixture left, as its `Outcome` reports it. */
interface Outcome {
  readonly error: string | undefined;
  readonly xs: number[];
  readonly rows: number;
  readonly others: number;
}

/** Imports the spawn fixture's golden against a fresh module registry and runs its walk `name`. */
async function runCompiledWalk(name: string): Promise<unknown> {
  const walk = await loadFixtureExport(
    fixturePath("divergent/lying-spawn-target", GOLDEN_FILE),
    name,
  );
  return walk();
}

describe("an each call compiled hoisted whose body spawns through a cast that lies about the iterated storage", () => {
  describe.runIf(DEBUG)("with DEBUG on", () => {
    it.each<{ walk: string; claimed: string; others: number }>([
      { walk: "spawnThroughLie", claimed: OTHER_KEY, others: 0 },
      { walk: "spawnManyThroughLie", claimed: OTHER_KEY, others: 0 },
      { walk: "spawnAfterTruth", claimed: OTHER_KEY, others: 1 },
      { walk: "spawnThroughTwin", claimed: TWIN_KEY, others: 0 },
    ])(
      "$walk throws the shape guard's error at the lying spawn, before it adds a row or any later write",
      async ({ walk, claimed, others }) => {
        const outcome = await runCompiledWalk(walk);

        expect(outcome).toStrictEqual({
          error: `ecstatic: shape guard expected ${claimed}, got ${SPOT_KEY}`,
          xs: [1, 102],
          rows: 2,
          others,
        } satisfies Outcome);
      },
    );
  });

  describe.runIf(!DEBUG)("with NDEBUG set", () => {
    it("spawns every row it reaches without throwing, the spawn guard stripped", async () => {
      const outcome = await runCompiledWalk("spawnThroughLie");

      expect(outcome).toStrictEqual({
        error: undefined,
        xs: [1101, 1102],
        rows: 4,
        others: 0,
      } satisfies Outcome);
    });
  });
});

/** The shape each storage of the list fixture has, and the shapes its casts claim, as the guard keys them. */
const LIST_KEYS = {
  real: "c11:QuarryStone{1:x=n}c10:QuarryReal{1:a=n}|",
  claimed: "c11:QuarryStone{1:x=n}c13:QuarryClaimed{1:b=n}|",
  other: "c11:QuarryOther{1:y=n}|",
};

/** Imports the export `name` of the list fixture's golden against a fresh module registry. */
async function loadCompiledList(name: string): Promise<(...args: unknown[]) => unknown> {
  return await loadFixtureExport(fixturePath("divergent/lying-list-element", GOLDEN_FILE), name);
}

/** The message of the error `run` throws, `undefined` when it returns. */
function thrownBy(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return undefined;
}

describe("an each call compiled over a list of storages, one of which a cast lies about", () => {
  describe.runIf(DEBUG)("with DEBUG on", () => {
    it.each([0, 2])(
      "throws the shape guard's error at the start of the lying storage's pass, over %i rows",
      async (rows) => {
        const visit = await loadCompiledList("visit");
        const visited: number[] = [];

        expect(() => visit(rows, visited)).toThrow(
          `ecstatic: shape guard expected ${LIST_KEYS.claimed}, got ${LIST_KEYS.real}`,
        );
        expect(visited).toStrictEqual([2, 1]);
      },
    );

    it.each([
      { name: "a literal filter that leaves it no row", walk: "visitSkipped", want: [2, 1] },
      { name: "a filter it has yet to resolve", walk: "visitBound", want: [0, 2, 1] },
    ])("throws the shape guard's error at the start of the pass under $name", async (row) => {
      const visit = await loadCompiledList(row.walk);

      const outcomes = [0, 2].map((rows) => {
        const visited: number[] = [];
        return { error: thrownBy(() => visit(rows, visited)), visited };
      });

      const error = `ecstatic: shape guard expected ${LIST_KEYS.claimed}, got ${LIST_KEYS.real}`;
      expect(outcomes).toStrictEqual([
        { error, visited: row.want },
        { error, visited: row.want },
      ]);
    });

    it.each([
      { pass: "second", agreesFirst: true, want: [2, 1] },
      { pass: "first", agreesFirst: false, want: [] },
    ])(
      "throws at the start of the $pass pass, the first whose storage a filter element lies about",
      async ({ agreesFirst, want }) => {
        const visit = await loadCompiledList("visitLyingFilter");
        const visited: number[] = [];

        expect(() => visit(agreesFirst, visited)).toThrow(/QuarryReal.*absent/u);
        expect(visited).toStrictEqual(want);
      },
    );

    it.each([
      { pass: "first", x: 102, xs: [1, 102, 3, 4] },
      { pass: "second", x: 104, xs: [1101, 1102, 3, 104] },
    ])(
      "throws the shape guard's error at a spawn the $pass pass makes through a lying cast",
      async ({ x, xs }) => {
        const walk = await loadCompiledList("spawnThroughLie");

        const outcome = walk(x);

        expect(outcome).toStrictEqual({
          error: `ecstatic: shape guard expected ${LIST_KEYS.other}, got ${LIST_KEYS.real}`,
          xs,
          rows: 2,
        });
      },
    );
  });

  describe.runIf(!DEBUG)("with NDEBUG set", () => {
    it("visits every row, the shape guards stripped", async () => {
      const visit = await loadCompiledList("visit");
      const visited: number[] = [];

      visit(2, visited);

      expect(visited).toStrictEqual([2, 1, 11, 10, 2, 1]);
    });

    it.each([
      { walk: "visitSkipped", argument: 2, want: [2, 1, 2, 1] },
      { walk: "visitBound", argument: 2, want: [0, 2, 1, 0, 11, 10, 0, 2, 1] },
      { walk: "visitLyingFilter", argument: true, want: [2, 1, 11, 10] },
    ])("runs $walk without throwing, its guards stripped", async ({ walk, argument, want }) => {
      const visit = await loadCompiledList(walk);
      const visited: number[] = [];

      visit(argument, visited);

      expect(visited).toStrictEqual(want);
    });

    it("spawns without throwing, the spawn guard stripped", async () => {
      const walk = await loadCompiledList("spawnThroughLie");

      const outcome = walk(104);

      expect(outcome).toStrictEqual({ error: undefined, xs: [1101, 1102, 1103, 1104], rows: 3 });
    });
  });
});
