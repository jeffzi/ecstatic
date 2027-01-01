import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Rule } from "../../../../src/plugin/optimizer/emit/catalog.js";
import { closeProject, SPAWN_TIMEOUT_MS } from "../project.js";
import {
  CASE_PRELUDE,
  EmitProject,
  everyRun,
  NAME_OF_SOURCE,
  RUN_TIMEOUT_MS,
  type RunCase,
} from "./emit-project.js";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

let project: EmitProject;

beforeAll(async () => {
  project = await EmitProject.open();
}, SPAWN_TIMEOUT_MS);

afterAll(() => closeProject(project.session));

/** The names {@link CASE_PRELUDE} lacks. */
const LIST_PRELUDE = `import { archetype, type EachFilter, get as read, hasAny, set } from "../src/ecstatic/index.js";
import { Stunned } from "./schema.js";

${NAME_OF_SOURCE}
`;

/**
 * Declares storages of one world that hold Shield in three ways: `required` in one row, `optional`
 * enabled in its first row and disabled in its second, and `absent`. Position.x numbers the rows from
 * 1. `seen` is what a scenario reports.
 */
const MIXED_STORAGES = `    const world = createWorld();
    const required = register(world, archetype([Position, Shield, Stunned]));
    const optional = register(world, archetype([Position], [Stunned, Shield]));
    const absent = register(world, archetype([Position]));
    const shielded = spawn(required, { Position: { x: 1, y: 0 }, Shield: { hp: 10, up: true, level: 1 } });
    spawn(optional, { Position: { x: 2, y: 0 }, Shield: { hp: 20, up: false, level: 2 } });
    spawn(optional, { Position: { x: 3, y: 0 }, Stunned: true });
    spawn(absent, { Position: { x: 4, y: 0 } });
    const seen: unknown[] = [];
`;

/** A scenario over {@link MIXED_STORAGES} that runs `lines` and reports `seen`. */
function mixedScenario(...lines: readonly string[]): string {
  const body = lines.map((line) => `    ${line}\n`).join("");
  return `export function scenario(): unknown {\n${MIXED_STORAGES}${body}    return seen;\n}\n`;
}

/**
 * A scenario whose loop over the three mixed storages runs `body` and catches what it throws.
 *
 * @param body - The statements the callback runs for each row.
 * @returns The scenario's source, which records the name of each error caught.
 */
function attempting(body: string): string {
  return mixedScenario(
    `each([required, optional, absent], (e: any) => { try { ${body} } catch (error) { seen.push(nameOf(error)); } });`,
  );
}

// ---------------------------------------------------------------------------
// Case tables
// ---------------------------------------------------------------------------

const RUN_CASES: readonly RunCase[] = [
  {
    name: "a presence test, a chain, and a tag of components one storage lacks",
    source: mixedScenario(
      "each([required, optional, absent], (e: any) => {",
      "    seen.push([e.Shield ? 1 : 0, !e.Shield, e.Shield != null, e.Shield !== null, e.Shield?.hp, e.Stunned]);",
      "    if (e.Shield ?? false) seen.push('shielded');",
      "});",
    ),
    expected: [
      [1, false, true, true, 10, true],
      "shielded",
      [0, true, false, true, null, true],
      [1, false, true, true, 20, null],
      "shielded",
      [0, true, false, true, null, null],
    ],
  },
  {
    name: "a field read of a component one storage lacks",
    source: attempting("seen.push(e.Shield.hp, e.Shield.up);"),
    expected: [10, true, "TypeError", 20, false, "TypeError"],
  },
  {
    name: "field writes of a component one storage lacks, whose values run before the throw as at runtime",
    source: attempting(
      "e.Shield.hp = seen.push('hp'); seen.push((e.Shield.up = seen.length > 0)); seen.push(e.Shield.hp);",
    ),
    expected: ["hp", true, 1, "hp", "TypeError", "hp", true, 6, "hp", "TypeError"],
  },
  {
    name: "compound writes of a component one storage lacks",
    source: attempting(
      "e.Shield.hp += 1; e.Shield.level++; seen.push(e.Shield.hp, e.Shield.level);",
    ),
    expected: [11, 2, "TypeError", 21, 3, "TypeError"],
  },
  {
    name: "an alias of a component one storage lacks",
    source: attempting(
      "const held = e.Shield; seen.push(held ? held.hp : 'none'); seen.push(held.up);",
    ),
    expected: [10, true, "none", "TypeError", 20, false, "none", "TypeError"],
  },
  {
    name: "slot patterns of a component one storage lacks",
    source: attempting(
      "const { hp, level = seen.push('default') } = e.Shield; seen.push(hp, level); const {} = e.Shield;",
    ),
    expected: [10, 1, "TypeError", 20, 2, "TypeError"],
  },
  {
    name: "presence calls on the current entity in a list of one storage",
    source: mixedScenario(
      "each([optional], (e) => { seen.push(has(optional, e.id, Shield), hasAny(world, e.id, [Shield, Stunned])); });",
    ),
    expected: [false, true, true, true],
  },
  {
    name: "world calls on the current entity in a list of two storages",
    source: mixedScenario(
      "each([required, optional], (e) => {",
      "    set(world, e.id, Position, { y: read(world, e.id, Position.x) * 10 });",
      "    seen.push(e.Position.y);",
      "    if (e.Position.x === 3) enable(world, e.id, Shield, { hp: 30 });",
      "    seen.push(read(world, e.id, Shield.hp));",
      "    if (e.Position.x === 2) disable(optional, e.id, Shield);",
      "});",
      "seen.push(read(required, shielded, Position.y));",
      "each([optional], (e) => { seen.push(has(world, e.id, Shield)); });",
    ),
    expected: [10, 10, 30, 30, 20, 20, 10, true, false],
  },
  {
    name: "a component one storage lacks, used in the rows a filter held in a binding leaves",
    source: mixedScenario(
      "const filters: EachFilter[] = [{ any: [Position] }, { none: [Stunned] }];",
      "for (const filter of filters) each([required, optional, absent], filter, (e: any) => {",
      "    const held = e.Shield;",
      "    const row: unknown[] = [e.Position.x, !e.Shield, e.Shield?.hp, held ? held.level : 'none'];",
      "    seen.push(row);",
      "    try { row.push(e.Shield.up); } catch (error) { row.push(nameOf(error)); }",
      "    try { e.Shield.hp += 1; } catch (error) { row.push(nameOf(error)); }",
      "    try { const { hp } = e.Shield; row.push(hp); } catch (error) { row.push(nameOf(error)); }",
      "});",
    ),
    expected: [
      [1, false, 10, 1, true, 11],
      [3, true, null, "none", "TypeError", "TypeError", "TypeError"],
      [2, false, 20, 2, false, 21],
      [4, true, null, "none", "TypeError", "TypeError", "TypeError"],
      [2, false, 21, 2, false, 22],
      [4, true, null, "none", "TypeError", "TypeError", "TypeError"],
    ],
  },
  {
    name: "a component read in no row a literal filter leaves without it",
    source: mixedScenario(
      "each([required, optional, absent], [Shield], (e: any) => { seen.push(e.Shield.hp); });",
      "seen.push(...[required, optional, absent].map(({ matchers }) => matchers.length));",
    ),
    expected: [10, 20, 0, 1, 0],
  },
  {
    name: "a call filtered by a binding that is the expression body of an arrow function, over two storages",
    source: mixedScenario(
      "const pick = <T,>(value: T): T => { seen.push('picked'); return value; };",
      "const bound: EachFilter = { none: [Stunned] };",
      "const run = (): void => each([optional, absent], pick(bound), (e) => { seen.push(e.Position.x); });",
      "seen.push(typeof run());",
    ),
    expected: ["picked", 2, 4, "undefined"],
  },
  {
    name: "a call filtered by a literal that is the expression body of an arrow function, over no storage",
    source: mixedScenario(
      "const pick = <T,>(value: T): T => { seen.push('picked'); return value; };",
      "const none = (): void => each([], { all: [pick(Shield)] }, () => { seen.push('never'); });",
      "seen.push(typeof none());",
    ),
    expected: ["picked", "undefined"],
  },
];

// ---------------------------------------------------------------------------
// Module sources
// ---------------------------------------------------------------------------

/**
 * A module whose one call site runs twice over two storages that need a row test for `filter`. A
 * compiled call reads their matchers only to resolve its filter.
 *
 * @param filter - The source text of the filter argument the call site passes.
 * @returns The module's source, whose scenario reports whether the first call read the matchers of
 *   each storage, how often the second one did, and the rows both visited.
 */
function resolvingSource(filter: string): string {
  return `${CASE_PRELUDE}${LIST_PRELUDE}
export function scenario(): unknown {
    const first = guarded().storage;
    const second = guarded().storage;
    const bound: EachFilter = { all: [Shield] };
    const reads = [0, 0];
    [first, second].forEach((storage, index) => {
        const { matchers } = storage;
        Object.defineProperty(storage, "matchers", {
            get: () => {
                reads[index] = (reads[index] ?? 0) + 1;
                return matchers;
            },
        });
    });
    const seen: number[] = [];
    const run = (): void => {
        each([first, second], ${filter}, (e) => { seen.push(e.Position.x); });
    };
    run();
    const once = [...reads];
    run();
    return { resolved: once.map((n) => n > 0), again: reads.map((n, i) => n - (once[i] ?? 0)), seen };
}
`;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("EmitFile", () => {
  describe("inline an each over a list of storages", () => {
    it.each(RUN_CASES)(
      "runs as the runtime call does in every mode, with checks on and stripped, for $name",
      async ({ source, expected }) => {
        const results = await project.runEverySetting(LIST_PRELUDE + source);

        expect(results).toStrictEqual(everyRun(expected));
      },
      RUN_TIMEOUT_MS,
    );

    it.each([
      { name: "a literal filter", filter: "{ all: [Shield] }" },
      { name: "a filter held in a binding", filter: "bound" },
    ])(
      "resolves $name for no listed storage when the call site runs again",
      async ({ filter }) => {
        const planned = await project.planned(resolvingSource(filter));
        const rewritten = await project.emitModule(planned, "resolving");

        const result = await project.run({ rewritten });

        expect(result).toStrictEqual({
          rewritten: { resolved: [true, true], again: [0, 0], seen: [1, 1, 1, 1] },
        });
      },
      RUN_TIMEOUT_MS,
    );

    it.each<{
      name: string;
      filter?: string;
      body: string;
      expected: readonly Rule[];
      absent: readonly Rule[];
    }>([
      {
        name: "a presence test of a component one storage lacks",
        body: "if (e.Shield) seen.push(1);",
        expected: ["storage-list", "presence-required", "presence-optional", "absent-presence"],
        absent: ["absent-field"],
      },
      {
        name: "a field of a component one storage lacks",
        body: "seen.push(e.Shield.hp);",
        expected: ["read-required-field", "read-optional-field", "absent-field"],
        absent: ["absent-presence"],
      },
      {
        name: "a literal filter that leaves the storage lacking the component no row",
        filter: "[Shield], ",
        body: "seen.push(e.Shield.hp);",
        expected: ["filter-trivial", "filter-masked", "filter-skip", "filter-element-guard"],
        absent: ["absent-field", "filter-runtime"],
      },
      {
        name: "a filter held in a binding",
        filter: "bound, ",
        body: "seen.push(e.Shield.hp);",
        expected: ["filter-runtime", "filter-runtime-object", "absent-field"],
        absent: ["filter-masked", "filter-element-guard"],
      },
    ])("names the rules its passes apply for $name", async (row) => {
      const { filter = "", body, expected, absent } = row;
      const source = mixedScenario(
        "const bound: EachFilter = { all: [Shield] };",
        `each([required, optional, absent], ${filter}(e: any) => { ${body} });`,
      );

      const { applied } = await project.rewrite(CASE_PRELUDE + LIST_PRELUDE + source);

      expect(applied).toStrictEqual(expect.arrayContaining([...expected]));
      expect(applied.filter((rule) => absent.includes(rule))).toStrictEqual([]);
    });

    it.each<{
      name: string;
      holder: string;
      body: string;
      expected: readonly Rule[];
      absent: Rule;
    }>([
      {
        name: "a default on a plain-array column",
        holder: "archetype([Position], [Mark])",
        body: "if (e.Mark) { const { first = 1 } = e.Mark; seen.push(first); }",
        expected: ["destructure-default-plain", "absent-field"],
        absent: "destructure-default-typed",
      },
      {
        name: "a tag required where it is held",
        holder: "archetype([Position, Stunned])",
        body: "const { Stunned } = e; seen.push(Stunned);",
        expected: ["required-tag", "absent-presence"],
        absent: "destructure-optional-tag",
      },
    ])(
      "names no rule of another storage kind for a pattern binding $name, over a storage lacking the component",
      async ({ holder, body, expected, absent }) => {
        const source = `const world = createWorld();
const holding = register(world, ${holder});
const lacking = register(world, archetype([Position]));
const seen: unknown[] = [];
each([holding, lacking], (e: any) => { ${body} });
`;

        const { applied } = await project.rewrite(CASE_PRELUDE + LIST_PRELUDE + source);

        expect(applied).toStrictEqual(expect.arrayContaining([...expected]));
        expect(applied).not.toContain(absent);
      },
    );
  });
});

describe("createRewriter", () => {
  describe("rewrite, when an each lists its storages", () => {
    it("compiles every list, whatever its filter and its length", async () => {
      const module =
        await project.rewriteModule(`import type { EachFilter } from "../src/ecstatic/index.js";
const world = createWorld();
const movers = register(world, Mover);
const statues = register(world, Statue);
const filter: EachFilter = { all: [Position] };
export let rows = 0;
each([movers, statues], () => { rows += 1; });
each([movers, statues], [Position], () => { rows += 1; });
each([statues], filter, () => { rows += 1; });
each([], { all: [Position] }, () => { rows += 1; });
each([], filter, () => { rows += 1; });
`);

      expect(module.output?.text).not.toContain("each([");
    });
  });
});
