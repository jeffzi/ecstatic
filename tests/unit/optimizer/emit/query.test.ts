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

/** Reads a component of a storage by its name, or the build's checks. */
const PER_CALL_READS = /componentByName|optionalBitLookup|NDEBUG/u;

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

/** A scenario over {@link MIXED_SCENARIO} whose query over optional Shield runs `lines` on each row. */
function mixedScenario(parameter: string, ...lines: readonly string[]): string {
  const body = lines.map((line) => `        ${line}\n`).join("");
  return `${MIXED_SCENARIO}    query(world, { all: [Position], any: [Shield, Boost] }, (${parameter}) => {
${body}    });
    return seen;
}
`;
}

/** A statement that runs `act`, then records what it gave or the error it threw. */
function recorded(act: string): string {
  return `try { ${act} } catch (error) { seen.push(nameOf(error)); }`;
}

const RUN_CASES: readonly RunCase[] = [
  {
    name: "a slot is tested, compared, and read through an optional chain",
    source: mixedScenario(
      "e",
      "seen.push([e.Position.x, e.Shield ? 1 : 0, !e.Shield, e.Shield == null, e.Shield === null]);",
      "seen.push([e.Shield?.hp, e.Shield?.up, e.Boost]);",
    ),
    expected: [
      [1, 1, false, false, false],
      [10, true, null],
      [3, 0, true, true, false],
      [null, null, true],
      [2, 1, false, false, false],
      [20, false, null],
      [4, 0, true, true, false],
      [null, null, true],
    ],
  },
  {
    name: "a field is read, written, and updated through a slot asserted present",
    source: mixedScenario(
      "e",
      recorded("seen.push(e.Shield!.hp);"),
      recorded("e.Shield!.hp = e.Position.x; seen.push(e.Shield!.hp);"),
      recorded("e.Shield!.level += 5; seen.push(e.Shield!.level);"),
    ),
    expected: [
      10,
      1,
      6,
      "TypeError",
      "TypeError",
      "TypeError",
      20,
      2,
      7,
      "TypeError",
      "TypeError",
      "TypeError",
    ],
  },
  {
    name: "a slot asserted present is destructured",
    source: mixedScenario(
      "e",
      recorded("const { hp, up: raised } = e.Shield!; seen.push(hp, raised);"),
      recorded('const {} = e.Shield!; seen.push("empty");'),
    ),
    expected: [
      10,
      true,
      "empty",
      "TypeError",
      "TypeError",
      20,
      false,
      "empty",
      "TypeError",
      "TypeError",
    ],
  },
  {
    name: "the view is destructured into aliases, a field, and a tag",
    source: mixedScenario(
      "{ Position: { x }, Shield: held, Boost: boosted }",
      "seen.push([x, held ? held.hp : 0, boosted]);",
    ),
    expected: [
      [1, 10, null],
      [3, 0, true],
      [2, 20, null],
      [4, 0, true],
    ],
  },
  {
    name: "no row reaches a read of a component its storage lacks",
    source: mixedScenario("e", "if (e.Position.x === 1) seen.push(e.Shield!.hp);"),
    expected: [10],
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
        ${recorded("seen.push(e.n!.x);")}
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
    name: "the call is the expression body of an arrow function",
    source: `${MIXED_SCENARIO}    const visit = () => query(world, [Shield], (e) => {
        seen.push(e.Shield.hp);
    });
    visit();
    visit();
    return seen;
}
`,
    expected: [10, 20, 10, 20],
  },
  {
    name: "a storage registered between two calls joins the second",
    source: `${MIXED_SCENARIO}    const visit = (): void => {
        query(world, [Shield], (e) => {
            seen.push(e.Shield.hp);
        });
    };
    visit();
    spawn(register(world, archetype([Shield])), { Shield: { hp: 30 } });
    visit();
    return seen;
}
`,
    expected: [10, 20, 10, 20, 30],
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

/** A module whose one function queries `target`, which may name the function's own `local`. */
function targetSource(target: string): string {
  return `${QUERY_PRELUDE}export function run(world: ReturnType<typeof createWorld>): void {
    const local = Position;
    void local;
    query(world, ${target}, () => {});
}
`;
}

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
      const { text } = await project.rewrite(CASE_PRELUDE + targetSource("[Position]"));

      const slot = /^var (\w+);$/mu.exec(text)?.[1];
      expect(slot).toBeDefined();
      expect(text).toContain(`${slot} ??= [Position]`);
    });

    it("builds a literal over a local binding at each call", async () => {
      const { text } = await project.rewrite(CASE_PRELUDE + targetSource("[local]"));

      expect(text).toContain("[local]");
      expect(text).not.toContain("??=");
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
        "throws at the first row that reads a field no storage holds with checks stripped",
        async () => {
          const source = lyingSource("{ spin: 0 }", 2, "if (e.Velocity.spin) visited += 0;");

          const { stripped } = await project.runEverySetting(QUERY_PRELUDE + source);

          expect(stripped).toStrictEqual({
            ...everyMode([1, expect.stringContaining("Cannot read properties of undefined")]),
            runtime: [2, "returned"],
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

      it.each(MODES)(
        "looks components up outside its row loops, and tests the gate once before its storage loop, in %s mode",
        async (mode) => {
          const { text } = await project.rewrite(CASE_PRELUDE + SOURCE, { mode });

          const [, ...rows] = text.split(ROW_LOOP_TEST);
          expect(rows).toHaveLength(2);
          expect(rows.filter((row) => PER_CALL_READS.test(row))).toStrictEqual([]);
          expect(rows.filter((row) => /\bmatched\w*\[/u.test(row))).toHaveLength(1);
          expect(text.split("typeof NDEBUG")).toHaveLength(2);
          expect(text.indexOf("typeof NDEBUG")).toBeLessThan(text.search(STORAGE_LOOP));
        },
      );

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
