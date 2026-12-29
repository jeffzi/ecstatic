import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { closeProject, SPAWN_TIMEOUT_MS } from "../project.js";
import {
  CASE_PRELUDE,
  EmitProject,
  everyMode,
  everyRun,
  MODES,
  RUN_TIMEOUT_MS,
  type RunCase,
} from "./emit-project.js";

/** Opens a row loop, after its declaration: a row loop is the only one that counts down. */
const ROW_LOOP_TEST = ">= 0;";

/** Opens the storage loop, the only loop that counts up from 0. */
const STORAGE_LOOP = /for \(let \w+ = 0;/u;

/** Looks a component of a storage up by its name. */
const COMPONENT_LOOKUP = /componentByName|optionalBitLookup/u;

/** The names {@link CASE_PRELUDE} lacks. */
const QUERY_PRELUDE = `import { archetype, component, query } from "../src/ecstatic/index.js";
import { Boost, Stunned } from "./schema.js";

/** The constructor name of \`error\`, or its type when it is no \`Error\`. */
function nameOf(error: unknown): string {
    return error instanceof Error ? error.constructor.name : typeof error;
}

`;

/**
 * Opens a scenario over a world whose rows hold Shield in three ways: required in the first storage,
 * optional in the second, enabled on its first row alone, and absent from the third. Position.x
 * numbers the rows from 1. A fourth storage is empty.
 */
const MIXED_SCENARIO = `export function scenario(): unknown {
    const world = createWorld();
    const required = register(world, archetype([Position, Shield]));
    const optional = register(world, archetype([Position], [Shield, Boost]));
    const absent = register(world, archetype([Position, Boost]));
    register(world, archetype([Position, Boost, Label]));
    spawn(required, { Position: { x: 1, y: 0 }, Shield: { hp: 10, up: true, level: 1 } });
    spawn(optional, { Position: { x: 2, y: 0 }, Shield: { hp: 20, up: false, level: 2 } });
    spawn(optional, { Position: { x: 3, y: 0 }, Boost: true });
    spawn(absent, { Position: { x: 4, y: 0 } });
    const seen: unknown[] = [];
`;

const RUN_CASES: readonly RunCase[] = [
  {
    name: "the view is destructured into aliases, a field, and a tag",
    source: `${MIXED_SCENARIO}    query(world, { all: [Position], any: [Shield, Boost] }, ({ Position: { x }, Shield: held, Boost: boosted }) => {
        seen.push([x, held ? held.hp : 0, boosted]);
    });
    return seen;
}
`,
    expected: [
      [1, 10, null],
      [3, 0, true],
      [2, 20, null],
      [4, 0, true],
    ],
  },
  {
    name: "an any component is named like a storage field",
    source: `const Count = component("n", { x: 0 });
const Mask = component("mask");

export function scenario(): unknown {
    const world = createWorld();
    spawn(register(world, archetype([Position], [Stunned])), { Position: { x: 1, y: 0 }, Stunned: true });
    const seen: unknown[] = [];
    query(world, { all: [Position], any: [Stunned, Count, Mask] }, (e) => {
        seen.push(e.n ? 1 : 0, e.n?.x, e.mask, e.Stunned);
        try { seen.push(e.n!.x); } catch (error) { seen.push(nameOf(error)); }
    });
    return seen;
}
`,
    expected: [0, null, null, true, "TypeError"],
  },
  {
    name: "bindings around the call are named like the loop's own",
    source: `${MIXED_SCENARIO}    const storages = 1, matchers = 2, storage = 3, matcher = 4, n = 5, i = 6, s = 7;
    const target = 8, resolved = 9, bit = 10, debug = 11, mask = 12, PositionRecord = 13;
    const outer = [storages, matchers, storage, matcher, n, i, s, target, resolved, bit, debug, mask, PositionRecord];
    query(world, [Position, Shield], (e) => {
        seen.push(e.Position.x + e.Shield.hp, storages + matchers + storage + matcher + n + i + s);
        seen.push(target + resolved + bit + debug + mask + PositionRecord);
    });
    query(world, [Position], (e) => {
        seen.push(e.Position.x);
    });
    return [seen, outer.length];
}
`,
    expected: [[11, 28, 63, 22, 28, 63, 1, 3, 2, 4], 13],
  },
  {
    name: "a destructured view follows a this parameter",
    source: `${MIXED_SCENARIO}    const x = 100;
    query(world, [Position, Shield], function (this: void, { Position: { x } }) {
        seen.push(x);
    });
    return [seen, x];
}
`,
    expected: [[1, 2], 100],
  },
  {
    name: "a pattern of the view binds nothing",
    source: `${MIXED_SCENARIO}    query(world, [Position, Shield], ({}) => {
        seen.push("parameter");
    });
    query(world, [Position, Shield], (e) => {
        const {} = e;
        seen.push(e.Position.x);
    });
    return seen;
}
`,
    expected: ["parameter", "parameter", 1, 2],
  },
  {
    name: "a callback redeclares its view with var, beside a query that is inlined",
    source: `${MIXED_SCENARIO}    const other = { id: 0, Position: { x: 50, y: 0 } };
    query(world, [Position, Shield], (e) => {
        var e = other as typeof e;
        seen.push(e.Position.x);
    });
    query(world, [Position, Shield], (e) => {
        seen.push(e.Position.x);
    });
    return seen;
}
`,
    expected: [50, 50, 1, 2],
  },
  {
    name: "the call follows a function without a body or a semicolon",
    source: `const world = createWorld();
spawn(register(world, Mover), { Position: { x: 1, y: 0 }, Velocity: { dx: 0, dy: 0 } });
const seen: number[] = [];
declare function log(): void
query(world, [Position], (e) => {
    seen.push(e.Position.x);
});

export function scenario(): unknown {
    return seen;
}
`,
    expected: [1],
  },
];

/**
 * The entry module of a cycle whose `total` sums the rows of two storages through a query over a
 * hoistable literal, called first while this module had not yet run and again once it has.
 */
const CYCLE_QUERY_ENTRY_SOURCE = `import { archetype, createWorld, query, register, spawn } from "../src/ecstatic/index.js";
import { Position, Velocity } from "../app/schema.js";
import { early } from "./partner.js";

export function total(): number {
    const world = createWorld();
    spawn(register(world, archetype([Position])), { Position: { x: 2, y: 0 } });
    spawn(register(world, archetype([Position], [Velocity])), { Position: { x: 3, y: 0 } });
    let sum = 0;
    query(world, [Position], (e) => {
        sum += e.Position.x;
    });
    return sum;
}

export function scenario(): unknown {
    return [early, total()];
}
`;

/** A module whose one function queries a literal over a module-level component. */
const LITERAL_TARGET_SOURCE = `${QUERY_PRELUDE}export function run(world: ReturnType<typeof createWorld>): void {
    query(world, [Position], () => {});
}
`;

/**
 * A scenario over one storage of Position and Velocity queried through a cast that claims Velocity
 * holds `claimed`.
 *
 * @param claimed - Source text of the fields the cast claims.
 * @param rows - How many rows the storage holds.
 * @param read - The statement the callback runs.
 * @returns The scenario module's source text; it gives the error's message, else `"returned"`.
 */
function lyingSource(claimed: string, rows: number, read: string): string {
  return `const claim = () => component("Velocity", ${claimed});
const Lie = Velocity as unknown as ReturnType<typeof claim>;

export function scenario(): unknown {
    const world = createWorld();
    const storage = register(world, Mover);
    for (let row = 0; row < ${rows}; row++) spawn(storage);
    let visited = 0;
    try {
        query(world, [Position, Lie], (e) => {
            visited += 1;
            ${read}
        });
    } catch (error) {
        return [visited, error instanceof Error ? error.message : "thrown"];
    }
    return [visited, "returned"];
}
`;
}

let project: EmitProject;

beforeAll(async () => {
  project = await EmitProject.open();
}, SPAWN_TIMEOUT_MS);

afterAll(() => closeProject(project.session));

describe("EmitFile", () => {
  describe("inline a query", () => {
    it.each(RUN_CASES)(
      "runs as the runtime call does in every mode, with checks on and stripped, when $name",
      async ({ source, expected }) => {
        const results = await project.runEverySetting(QUERY_PRELUDE + source);

        expect(results).toStrictEqual(everyRun(expected));
      },
      RUN_TIMEOUT_MS,
    );

    it(
      "runs as the runtime call does when a circular import calls it before its module has run",
      async () => {
        const { text, checked, stripped } = await project.runCycle(
          "cycle-query",
          CYCLE_QUERY_ENTRY_SOURCE,
        );

        const want = { runtime: [5, 5], rewritten: [5, 5] };
        expect(text).not.toContain("query(world");
        expect({ checked, stripped }).toStrictEqual({ checked: want, stripped: want });
      },
      RUN_TIMEOUT_MS,
    );

    it("builds a hoistable literal once, in a file-level slot the first call fills", async () => {
      const { text } = await project.rewrite(CASE_PRELUDE + LITERAL_TARGET_SOURCE);

      const slot = /^var (\w+);$/mu.exec(text)?.[1];
      expect(text).toContain(`${slot} ??= [Position]`);
    });

    it.each([
      { local: "its storage index", name: "s" },
      { local: "the descriptor of a component it hoists", name: "PositionComponent" },
    ])("names the rule of an outer binding named like $local", async ({ name }) => {
      const source = `${QUERY_PRELUDE}const ${name} = 2;

export function run(world: ReturnType<typeof createWorld>): void {
    query(world, [Position], (e) => {
        e.Position.x *= ${name};
    });
}
`;

      const { applied } = await project.rewrite(CASE_PRELUDE + source);

      expect(applied).toContain("outer-binding");
    });

    describe("when the type of a component lies about its fields", () => {
      it.each([
        {
          name: "another kind, over a storage with rows",
          source: lyingSource("{ dx: false, dy: 0 }", 2, "if (e.Velocity.dx) visited += 0;"),
          key: "c8:Velocity{2:dx=b,2:dy=n}",
          visited: 2,
        },
        {
          name: "another field, over an empty storage",
          source: lyingSource("{ spin: 0 }", 0, "visited += e.Velocity.spin;"),
          key: "c8:Velocity{4:spin=n}",
          visited: 0,
        },
      ])(
        "throws before any row with checks on, and returns with them stripped, for $name",
        async ({ source, key, visited }) => {
          const results = await project.runEverySetting(QUERY_PRELUDE + source);

          const returned = [visited, "returned"];
          expect(results).toStrictEqual({
            checked: {
              ...everyMode([0, expect.stringContaining(`expected ${key}`)]),
              runtime: returned,
            },
            stripped: everyMode(returned),
          });
        },
        RUN_TIMEOUT_MS,
      );

      it(
        "returns as the runtime call does when the callback leaves that component alone",
        async () => {
          const source = lyingSource("{ spin: 0 }", 2, "visited += e.Position.x;");

          const results = await project.runEverySetting(QUERY_PRELUDE + source);

          expect(results).toStrictEqual(everyRun([2, "returned"]));
        },
        RUN_TIMEOUT_MS,
      );
    });

    describe("when the loop reads what a storage holds", () => {
      const SOURCE = `${QUERY_PRELUDE}export function sum(world: ReturnType<typeof createWorld>): number {
    let total = 0;
    query(world, { all: [Position, Velocity], any: [Shield, Label] }, (e) => {
        total += e.Position.x;
        if (e.Shield) total += e.Shield.hp;
    });
    return total;
}
`;

      it.each(MODES)("looks components up before its row loops, in %s mode", async (mode) => {
        const { text } = await project.rewrite(CASE_PRELUDE + SOURCE, { mode });

        const [before, ...rows] = text.split(ROW_LOOP_TEST);
        expect(before).toMatch(COMPONENT_LOOKUP);
        expect(rows.filter((row) => COMPONENT_LOOKUP.test(row))).toStrictEqual([]);
      });

      it.each(MODES)("tests rows in only one of its two row loops, in %s mode", async (mode) => {
        const { text } = await project.rewrite(CASE_PRELUDE + SOURCE, { mode });

        const [, ...rows] = text.split(ROW_LOOP_TEST);
        expect(rows).toHaveLength(2);
        expect(rows.filter((row) => /\bmatched\w*\[/u.test(row))).toHaveLength(1);
      });

      it.each(MODES)("reads the gate once, before its storage loop, in %s mode", async (mode) => {
        const { text } = await project.rewrite(CASE_PRELUDE + SOURCE, { mode });

        const [before, ...after] = text.split("typeof NDEBUG");
        expect(after).toHaveLength(1);
        expect(before).not.toMatch(STORAGE_LOOP);
      });

      it("reads only the components the callback touches", async () => {
        const { text } = await project.rewrite(CASE_PRELUDE + SOURCE);

        const names = [...text.matchAll(/componentByName\.get\("(\w+)"\)/gu)].map(
          ([, name]) => name,
        );
        expect(new Set(names)).toStrictEqual(new Set(["Position", "Shield"]));
      });
    });
  });
});
