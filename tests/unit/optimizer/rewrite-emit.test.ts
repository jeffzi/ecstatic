import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { shapeKey } from "../../../src/plugin/optimizer/facts.js";
import {
  CASE_PRELUDE,
  eachRewrites,
  EmitProject,
  everyMode,
  filterOutcome,
  MODE_SOURCE,
  RUN_TIMEOUT_MS,
  rewriteAt,
  solePass,
} from "./emit/emit-project.js";
import { declarationCounts, ROW_LOOP } from "./printed.js";
import { closeProject, SPAWN_TIMEOUT_MS, writeProject } from "./project.js";

/** The shape guard of a loop, capturing the shape key it checks the storage against. */
const SHAPE_GUARD = /assertShape\(\w+, "([^"]*)"\)/gu;

/** A shape guard on a line of its own, gated by the `DEBUG` initializer of the alternate runtime root. */
const ROOT_GATED_GUARD = /^\(typeof NDEBUG !== "string"\) && ecstatic_internal\.assertShape\(/u;

let project: EmitProject;

beforeAll(async () => {
  project = await EmitProject.open();
}, SPAWN_TIMEOUT_MS);

afterAll(() => closeProject(project.session));

/**
 * Splits emitted file text at its row loop openers.
 *
 * @param text - The text of an emitted file.
 * @returns The text before the first row loop opener (`before`), the pieces after each opener
 *   (`loops`), and those pieces rejoined with the opener (`inside`).
 */
function splitAtLoops(text: string): { before: string; loops: string[]; inside: string } {
  const [before = "", ...loops] = text.split(ROW_LOOP);
  return { before, loops, inside: loops.join(ROW_LOOP) };
}

/** The shape key each shape guard in `text` checks its storage against, in order. */
function guards(text: string): string[] {
  return [...text.matchAll(SHAPE_GUARD)].map(([, key = ""]) => key);
}

/** The lines of `text` that read `NDEBUG`, trimmed. */
function ndebugLines(text: string): string[] {
  return text
    .split("\n")
    .filter((line) => line.includes("NDEBUG"))
    .map((line) => line.trim());
}

/**
 * The entry module of a cycle whose `total` sums the rows of a Guarded storage that an inlined loop
 * visits for the filter `{ all: [Shield] }`, written in the loop's call or held in a binding.
 *
 * @param bound - Whether the filter is held in a binding, which is resolved at runtime.
 * @returns The entry module's text.
 */
function cycleGuardedSource(bound: boolean): string {
  const imports = bound ? "each, type EachFilter" : "each";
  const binding = bound ? "    const filter: EachFilter = { all: [Shield] };\n" : "";
  const filter = bound ? "filter" : "{ all: [Shield] }";
  return `import { ${imports} } from "../src/ecstatic/index.js";
import { Shield, guarded } from "../app/schema.js";
import { early } from "./partner.js";

export function total(): number {
    const { storage } = guarded();
${binding}    let sum = 0;
    each(storage, ${filter}, (e) => {
        sum += e.Position.x;
    });
    return sum;
}

export function scenario(): unknown {
    return early;
}
`;
}

/**
 * The entry module of a cycle whose `total` sums, over a Guarded storage, the rows an inlined loop's
 * literal filter folds to a matcher for.
 */
const CYCLE_MASKED_ENTRY_SOURCE = cycleGuardedSource(false);

/**
 * The entry module of a cycle whose `total` sums, over a Guarded storage, the rows an inlined loop
 * visits for a filter held in a binding, which is resolved at runtime.
 */
const CYCLE_RUNTIME_FILTER_ENTRY_SOURCE = cycleGuardedSource(true);

/** Two `each` calls over Mover storages and one over a Statue storage, in a strict-mode file. */
const PREAMBLE_SOURCE = `"use strict";
import { createWorld, each, register } from "../src/ecstatic/index.js";
import { Mover, Statue } from "./schema.js";
const movers = register(createWorld(), Mover);
const statues = register(createWorld(), Statue);
const others = register(createWorld(), Mover);
each(movers, (e) => {
    e.Position.x = 1;
});
each(statues, (e) => {
    e.Position.x = 2;
});
each(others, (e) => {
    e.Position.x = 3;
});
`;

describe("EmitFile", () => {
  describe("inline", () => {
    it.each([
      {
        name: "rows run from the last to the first, reading and writing fields and id",
        source: `export function scenario(): unknown {
    const movers = register(createWorld(), Mover);
    const ids = [
        spawn(movers, { Position: { x: 1, y: 0 }, Velocity: { dx: 2, dy: 0 } }),
        spawn(movers, { Position: { x: 5, y: 0 }, Velocity: { dx: -1, dy: 0 } }),
        spawn(movers, { Position: { x: 10, y: 0 }, Velocity: { dx: 3, dy: 0 } }),
    ];
    const order: number[] = [];
    each(movers, (e) => {
        order.push(ids.indexOf(e.id));
        e.Position.x = e.Position.x + e.Velocity.dx;
    });
    return { order, xs: ids.map((id) => get(movers, id, Position.x)) };
}
`,
        expected: { order: [2, 1, 0], xs: [3, 4, 13] },
      },
      {
        name: "the storage argument is evaluated once, before any row, even when the body reassigns it",
        source: `export function scenario(): unknown {
    const a = register(createWorld(), Mover);
    const b = register(createWorld(), Mover);
    spawn(a, { Position: { x: 0, y: 0 }, Velocity: { dx: 0, dy: 0 } });
    spawn(a, { Position: { x: 0, y: 0 }, Velocity: { dx: 0, dy: 0 } });
    spawn(b, { Position: { x: 0, y: 0 }, Velocity: { dx: 0, dy: 0 } });
    spawn(b, { Position: { x: 0, y: 0 }, Velocity: { dx: 0, dy: 0 } });
    spawn(b, { Position: { x: 0, y: 0 }, Velocity: { dx: 0, dy: 0 } });
    let current = a;
    let rows = 0;
    each(current, () => {
        current = b;
        rows += 1;
    });
    let calls = 0;
    const pick = (): typeof a => {
        calls += 1;
        return a;
    };
    each(pick(), () => {
        calls += 10;
    });
    return { rows, calls };
}
`,
        expected: { rows: 2, calls: 21 },
      },
      {
        name: "two loops in one function over components sharing a field name keep every column apart",
        source: `export function scenario(): unknown {
    const sized = register(createWorld(), Sized);
    const ids = [
        spawn(sized, { Position: { x: 1, y: 0 }, Scale: { x: 10, y: 0 } }),
        spawn(sized, { Position: { x: 2, y: 0 }, Scale: { x: 20, y: 0 } }),
    ];
    const i = 100, x = 1000;
    each(sized, (e) => {
        e.Position.x = e.Position.x + e.Scale.x + i;
    });
    each(sized, (e) => {
        e.Scale.x = e.Scale.x + e.Position.x + x;
    });
    return ids.map((id) => [get(sized, id, Position.x), get(sized, id, Scale.x)]);
}
`,
        expected: [
          [111, 1121],
          [122, 1142],
        ],
      },
      {
        name: "a call that is the expression body of an arrow function runs on every call of the arrow",
        source: `export function scenario(): unknown {
    const movers = register(createWorld(), Mover);
    spawn(movers, { Position: { x: 1, y: 0 }, Velocity: { dx: 0, dy: 0 } });
    spawn(movers, { Position: { x: 2, y: 0 }, Velocity: { dx: 0, dy: 0 } });
    const seen: unknown[] = [];
    const run = (): void => each(movers, (e) => {
        seen.push(e.Position.x);
    });
    seen.push(typeof run());
    run();
    return seen;
}
`,
        expected: [2, 1, "undefined", 2, 1],
      },
      {
        name: "a callback redeclares its view with var, beside a loop that is inlined",
        source: `export function scenario(): unknown {
    const movers = register(createWorld(), Mover);
    spawn(movers, { Position: { x: 1, y: 0 }, Velocity: { dx: 0, dy: 0 } });
    const other = { id: 0, Position: { x: 50, y: 0 }, Velocity: { dx: 0, dy: 0 } };
    const seen: number[] = [];
    each(movers, (e) => {
        var e = other as typeof e;
        seen.push(e.Position.x);
    });
    each(movers, (e) => {
        for (var e of [other as typeof e]) seen.push(e.Position.x);
        seen.push(e.Position.x);
    });
    each(movers, (e) => {
        seen.push(e.Position.x);
    });
    return seen;
}
`,
        expected: [50, 50, 50, 1],
      },
      {
        name: "a callback declares a function named like its view, beside a loop that is inlined",
        source: `export function scenario(): unknown {
    const movers = register(createWorld(), Mover);
    spawn(movers, { Position: { x: 1, y: 0 }, Velocity: { dx: 0, dy: 0 } });
    const seen: unknown[] = [];
    try {
        each(movers, (e) => {
            seen.push(e.Position.x);
            function e(): void {}
        });
    } catch (error) {
        seen.push(error instanceof TypeError);
    }
    each(movers, ({ Position: p }) => {
        seen.push(typeof p);
        function p(): void {}
    });
    each(movers, (e) => {
        seen.push(e.Position.x);
    });
    return seen;
}
`,
        expected: [true, "function", 1],
      },
      {
        name: "the call follows a function without a body or a semicolon",
        source: `const movers = register(createWorld(), Mover);
spawn(movers, { Position: { x: 1, y: 0 }, Velocity: { dx: 0, dy: 0 } });
const seen: number[] = [];
declare function log(): void
each(movers, (e) => {
    seen.push(e.Position.x);
});
export declare function report(): void
each(movers, (e) => {
    seen.push(e.Position.x + 10);
});

export function scenario(): unknown {
    return seen;
}
`,
        expected: [1, 11],
      },
    ])(
      "runs the body as the runtime call does when $name",
      async ({ source, expected }) => {
        const results = await project.runEveryMode(source);

        expect(results).toStrictEqual(everyMode(expected));
      },
      RUN_TIMEOUT_MS,
    );

    it(
      "runs an expression body that starts with a function expression as the runtime call does",
      async () => {
        const source = `export function scenario(): unknown {
    const movers = register(createWorld(), Mover);
    spawn(movers, { Position: { x: 1, y: 0 }, Velocity: { dx: 0, dy: 0 } });
    spawn(movers, { Position: { x: 2, y: 0 }, Velocity: { dx: 0, dy: 0 } });
    const seen: unknown[] = [];
    each(movers, (e) => function (x: number) {
        seen.push(x * 100);
    }.call(undefined, e.Position.x));
    return seen;
}
`;

        const results = await project.runEveryMode(source);

        expect(results).toStrictEqual(everyMode([200, 100]));
      },
      RUN_TIMEOUT_MS,
    );

    describe("when a circular import calls the loop before its module has run", () => {
      it.each([
        {
          name: "a loop whose literal filter folds to a matcher",
          dir: "cycle-masked",
          entry: CYCLE_MASKED_ENTRY_SOURCE,
          filter: "masked",
          expected: 1,
        },
        {
          name: "a loop whose filter is resolved at runtime",
          dir: "cycle-runtime-filter",
          entry: CYCLE_RUNTIME_FILTER_ENTRY_SOURCE,
          filter: "runtime",
          expected: 1,
        },
      ])(
        "runs $name as the runtime call does, with checks on and stripped",
        async ({ dir, entry, filter, expected }) => {
          const { planned, checked, stripped } = await project.runCycle(dir, entry);

          expect({
            filter: filterOutcome(rewriteAt(planned, 0)),
            checked,
            stripped,
          }).toStrictEqual({
            filter,
            checked: { runtime: expected, rewritten: expected },
            stripped: { runtime: expected, rewritten: expected },
          });
        },
        RUN_TIMEOUT_MS,
      );
    });

    describe("when reading the storage arrays", () => {
      const HOISTS = [/\.x[,;]/u, /\.y[,;]/u, /\.entities[,;]/u, /\.mask[,;]/u];
      const INDEXES = [/\.x\[/u, /\.y\[/u, /\.entities\[/u, /\.mask\[/u];

      it("reads each column, the entity array, and the mask into locals before the loop in hoisted mode", async () => {
        const { text } = await project.rewrite(CASE_PRELUDE + MODE_SOURCE, { mode: "hoisted" });

        const { before, loops, inside } = splitAtLoops(text);
        expect(loops).not.toHaveLength(0);
        expect(HOISTS.filter((pattern) => !pattern.test(before))).toStrictEqual([]);
        expect(inside).toMatch(/\w+\[i\w*\] = \w+\[i\w*\] \+ \w+\[i\w*\]/u);
        expect(INDEXES.filter((pattern) => pattern.test(inside))).toStrictEqual([]);
      });

      it("reads every column, the entity array, and the mask through their owner on each access in realloc-safe mode", async () => {
        const { text } = await project.rewrite(CASE_PRELUDE + MODE_SOURCE, {
          mode: "realloc-safe",
        });

        const { before, loops, inside } = splitAtLoops(text);
        expect(loops).not.toHaveLength(0);
        expect(HOISTS.filter((pattern) => pattern.test(before))).toStrictEqual([]);
        expect(INDEXES.filter((pattern) => !pattern.test(inside))).toStrictEqual([]);
      });
    });

    it("declares every name once, user names under their own, in hoisted mode", async () => {
      const source = `export function scenario(): unknown {
    const sized = register(createWorld(), Sized);
    const storage = 1, n = 2, i = 3, x = 4, entities = 5;
    let total = storage + n + i + x + entities;
    each(sized, (e) => {
        total += e.Position.x + e.Scale.x + e.id;
    });
    each(sized, (e) => {
        e.Scale.x = e.Position.x;
    });
    return total;
}
`;

      const { text } = await project.rewrite(CASE_PRELUDE + source, { mode: "hoisted" });

      const counts = declarationCounts(text);
      expect(text.split(ROW_LOOP)).toHaveLength(3);
      expect([...counts].filter(([, count]) => count !== 1)).toStrictEqual([]);
      expect(
        ["sized", "storage", "n", "i", "x", "entities", "total"].filter(
          (name) => !counts.has(name),
        ),
      ).toStrictEqual([]);
    });

    describe("when guarding the compiled shape", () => {
      /**
       * Casts an empty storage to a shape it lacks, in a file that binds `ecstatic_internal`,
       * `DEBUG` and `shapeKey` itself, which the guard's inline gate and literal key must not read.
       */
      const GUARD_SOURCE = `const ecstatic_internal = 0;
const DEBUG = false;
const shapeKey = "banana";

export function scenario(): unknown {
    const statues = register(createWorld(), Statue);
    const movers = statues as unknown as Storage<typeof Mover>;
    let rows = ecstatic_internal;
    try {
        each(movers, () => {
            rows += 1;
        });
    } catch (error) {
        return error instanceof Error ? error.message : "thrown";
    }
    return DEBUG ? shapeKey : "returned";
}
`;

      it(
        "throws naming the compiled shape before any row with DEBUG on, and returns as the runtime does under NDEBUG",
        async () => {
          const planned = await project.planned(CASE_PRELUDE + GUARD_SOURCE);
          const module = await project.emitModule(planned, "guarded");
          const key = shapeKey(solePass(rewriteAt(planned, 0)).shape);

          const results = await project.runSettings({ rewritten: module });

          expect(results).toStrictEqual({
            checked: { rewritten: expect.stringContaining(key) },
            stripped: { rewritten: "returned" },
          });
        },
        RUN_TIMEOUT_MS,
      );

      it("guards each loop with its own site's shape key", async () => {
        const planned = await project.planned(PREAMBLE_SOURCE);

        const { text } = await project.emit(planned);

        expect(guards(text)).toStrictEqual(
          eachRewrites(planned).map((inlining) => shapeKey(solePass(inlining).shape)),
        );
        expect(new Set(guards(text)).size).toBe(2);
      });
    });

    describe("when guarding a literal filter's elements", () => {
      /** A module whose filtered loop casts a component's type, reporting the throw, rows, and matchers. */
      const filterGuardSource = (
        lie: string,
        filter: string,
        actual: string,
        expectPresent: boolean,
      ): string => `import { assertFilterMember } from "../src/ecstatic/internal.js";
${CASE_PRELUDE}
export function scenario(): unknown {
    const { storage } = guarded();
    const lie = ${lie};
    const visited: number[] = [];
    let outcome = "returned";
    try {
        each(storage, ${filter}, (e) => {
            visited.push(e.Position.x);
        });
    } catch (error) {
        outcome = error instanceof Error ? error.message : "thrown";
    }
    try {
        assertFilterMember(storage, ${actual}, ${String(expectPresent)});
    } catch (error) {
        if (error instanceof Error && error.message === outcome) outcome = "filter guard";
    }
    return { outcome, visited, matchers: storage.matchers.length };
}
`;

      it.each([
        {
          name: "an element present where the fold took it absent and dropped the filter",
          lie: "Shield as unknown as typeof Velocity",
          filter: "{ none: [lie] }",
          actual: "Shield",
          expectPresent: false,
          stripped: { outcome: "returned", visited: [2, 1], matchers: 0 },
        },
        {
          name: "an element absent where the fold took it present and built a matcher",
          lie: "Velocity as unknown as typeof Shield",
          filter: "{ all: [lie] }",
          actual: "Velocity",
          expectPresent: true,
          stripped: { outcome: "returned", visited: [1], matchers: 1 },
        },
        {
          name: "an element present where the fold took it absent and skipped the pass",
          lie: "Shield as unknown as typeof Velocity",
          filter: "{ all: [lie] }",
          actual: "Shield",
          expectPresent: false,
          stripped: { outcome: "returned", visited: [], matchers: 0 },
        },
      ])(
        "guards the fold's element presence only with DEBUG on, for $name",
        async ({ lie, filter, actual, expectPresent, stripped: expectedStripped }) => {
          const planned = await project.planned(
            filterGuardSource(lie, filter, actual, expectPresent),
          );
          const module = await project.emitModule(planned, "filter-guarded");

          const { checked, stripped } = await project.runSettings({ rewritten: module });

          expect({ checked, stripped }).toStrictEqual({
            checked: { rewritten: { outcome: "filter guard", visited: [], matchers: 0 } },
            stripped: { rewritten: expectedStripped },
          });
        },
        RUN_TIMEOUT_MS,
      );
    });

    describe("when adding the file preamble", () => {
      it("adds the internal import once", async () => {
        const planned = await project.planned(PREAMBLE_SOURCE);

        const { text } = await project.emit(planned);

        expect(text.split('from "ecstatic/internal"')).toHaveLength(2);
      });

      it("gates the guards with the DEBUG initializer of the runtime root it is given", async () => {
        const root = writeProject({
          "src/ecstatic/debug.ts": `declare const NDEBUG: unknown;

/** Whether the checks run. */
export const DEBUG: boolean = typeof NDEBUG !== "string";
`,
        });

        const planned = await project.planned(PREAMBLE_SOURCE);

        const { text } = await project.emit(planned, { root });

        expect(ndebugLines(text)).toStrictEqual(
          planned.rewrites.map(() => expect.stringMatching(ROOT_GATED_GUARD)),
        );
      });
    });

    it.each([
      {
        name: "an each over one storage with none",
        call: "each(movers, (e) => { sum += e.Position.x; });",
      },
      {
        name: "an each over two storages with one",
        call: "each([movers, statues], (e) => { sum += e.Position.x; });",
      },
      {
        name: "a query with none",
        call: "query(world, [Position], (e) => { sum += e.Position.x; });",
      },
    ])("throws when the callback's view entries are one short, for $name", async ({ call }) => {
      const planned = await project.planned(`${CASE_PRELUDE}
import { query } from "../src/ecstatic/index.js";
const world = createWorld();
const movers = register(world, Mover);
const statues = register(world, Statue);
export let sum = 0;
${call}
`);

      const emitting = project.emit(planned, {
        inline: (file, inlining, views) => {
          file.inline(inlining, views.slice(0, -1));
        },
      });

      await expect(emitting).rejects.toThrow(Error);
    });

    describe("when inlining a site throws once its loop is built", () => {
      it.each([
        {
          name: "the first site, whose loop allocated the preamble's namespace name",
          failing: [0],
        },
        { name: "every site, so no loop is left to need the preamble", failing: [0, 1, 2] },
      ])("leaves the file as it was for $name", async ({ failing }) => {
        const planned = await project.planned(PREAMBLE_SOURCE);
        const failingCalls = new Set(failing.map((index) => rewriteAt(planned, index).call));
        const expected = await project.emit(planned, {
          inline: (file, inlining, views) => {
            if (!failingCalls.has(inlining.call)) file.inline(inlining, views);
          },
        });
        const thrown: unknown[] = [];

        const actual = await project.emit(planned, {
          beforeCommit: (inlining) => {
            if (failingCalls.has(inlining.call)) throw new Error("banana split");
          },
          inline: (file, inlining, views) => {
            try {
              file.inline(inlining, views);
            } catch (error) {
              thrown.push(error instanceof Error ? error.message : error);
            }
          },
        });

        expect(thrown).toStrictEqual(failing.map(() => "banana split"));
        expect(actual).toStrictEqual(expected);
      });
    });
  });
});
