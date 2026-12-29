import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Mode } from "../../../../src/plugin/optimizer/plan.js";
import { closeProject, SPAWN_TIMEOUT_MS } from "../project.js";
import { EmitProject, RUN_TIMEOUT_MS } from "./emit-project.js";

let project: EmitProject;

beforeAll(async () => {
  project = await EmitProject.open();
}, SPAWN_TIMEOUT_MS);

afterAll(() => closeProject(project.session));

/** The opening of a loop over every row a scenario spawns, for each op that iterates. */
interface Loop {
  readonly op: "each" | "query";
  /** The call's text up to its callback. */
  readonly open: string;
}

const GUARDED_LOOPS: readonly Loop[] = [
  { op: "each", open: "each(storage, " },
  { op: "query", open: "query(world, { all: [Position, Flags], any: [Shield, Stunned] }, " },
];

const HANDLER_LOOPS: readonly Loop[] = [
  { op: "each", open: "each(storage, " },
  { op: "query", open: "query(world, { all: [Position], any: [Handler] }, " },
];

/** The rest of a loop that always compiles and pushes each row's Position.x to `seen`. */
const READING_CALLBACK = "(e) => { seen.push(e.Position.x); });";

/**
 * A scenario over a Guarded storage, whose rows hold Position.x 1 and 2 and Flags.on true and
 * false, that reports `seen` and the columns the callbacks leave. The first `grow` call spawns
 * past the storage's capacity, and so does the first conversion of `seven`, an `any` worth 7.
 *
 * @param statements - The loops the scenario runs.
 * @returns The case file's text after the prelude.
 */
function guardedScenario(statements: string): string {
  return `import { query, set } from "../src/ecstatic/index.js";
import { Stunned } from "./schema.js";

export function scenario(): unknown {
    const { world, storage, ids } = guarded();
    let small = true;
    const grow = (value: number): number => {
        if (small) {
            small = false;
            spawnMany(storage, 64);
        }
        return value;
    };
    const seven: any = { valueOf: () => grow(7) };
    const seen: unknown[] = [];
    ${statements}
    return {
        seen,
        xs: ids.map((id) => get(storage, id, Position.x)),
        ys: ids.map((id) => get(storage, id, Position.y)),
        ons: ids.map((id) => get(storage, id, Flags.on)),
    };
}
`;
}

/** What {@link guardedScenario} reports when no callback writes or records anything. */
const UNTOUCHED = { seen: [], xs: [1, 2], ys: [0, 0], ons: [true, false] };

/** Callback bodies that compile, with the loop's planned mode and what the runtime leaves. */
const PLANNED_BODIES: readonly {
  readonly name: string;
  /** Statements before the loop, declaring what the body uses. */
  readonly given?: string;
  readonly body: string;
  readonly mode: Mode;
  readonly expected: unknown;
}[] = [
  {
    name: "a compound assignment through a non-null assertion, past a growth",
    body: "e.Position.x! += grow(5);",
    mode: "realloc-safe",
    expected: { ...UNTOUCHED, xs: [6, 7] },
  },
  {
    name: "a compound assignment through an as cast, past a growth",
    body: "(e.Position.x as number) += grow(5);",
    mode: "realloc-safe",
    expected: { ...UNTOUCHED, xs: [6, 7] },
  },
  {
    name: "a compound assignment through an angle-bracket cast, past a growth",
    body: "(<number>e.Position.x) += grow(5);",
    mode: "realloc-safe",
    expected: { ...UNTOUCHED, xs: [6, 7] },
  },
  {
    name: "a boolean column assigned through a non-null assertion",
    body: "e.Flags.on! = e.Position.x > 1;",
    mode: "hoisted",
    expected: { ...UNTOUCHED, ons: [false, true] },
  },
  {
    name: "the values of boolean assignments through a cast and an assertion",
    body: "e.Position.y = +((e.Flags.on as boolean) = false) + +(e.Flags.on! ||= e.Position.x > 1);",
    mode: "hoisted",
    expected: { ...UNTOUCHED, ys: [0, 1], ons: [false, true] },
  },
  {
    name: "an assigned any that grows the storage as it converts",
    body: "e.Position.x = seven;",
    mode: "realloc-safe",
    expected: { ...UNTOUCHED, xs: [7, 2] },
  },
  {
    name: "an any assigned with ||= that grows the storage as it converts",
    body: "e.Position.y ||= seven;",
    mode: "realloc-safe",
    expected: { ...UNTOUCHED, ys: [7, 0] },
  },
  {
    name: "an any assigned with &&= that grows the storage as it converts",
    body: "e.Position.x &&= seven;",
    mode: "realloc-safe",
    expected: { ...UNTOUCHED, xs: [7, 2] },
  },
  {
    name: "an any assigned through an alias that grows the storage as it converts",
    body: "const held = e.Position; held.x = seven;",
    mode: "realloc-safe",
    expected: { ...UNTOUCHED, xs: [7, 2] },
  },
  {
    name: "a getter behind Readonly that grows the storage",
    given: `class Gauge { get level(): number { return grow(5); } }
    const gauge: Readonly<Gauge> = new Gauge();`,
    body: "e.Position.x = gauge.level;",
    mode: "realloc-safe",
    expected: { ...UNTOUCHED, xs: [5, 5] },
  },
  {
    name: "a frozen getter that grows the storage as set reads it",
    given: "const frozen = Object.freeze({ get x(): number { return grow(5); } });",
    body: "set(storage, e.id, Position, frozen); e.Position.y = e.Position.x;",
    mode: "realloc-safe",
    expected: { ...UNTOUCHED, xs: [5, 5], ys: [5, 5] },
  },
  {
    name: "an any field that grows the storage as set converts it in another storage",
    given: `const others = register(createWorld(), Mover);
    const other = spawn(others, { Position: { x: 0, y: 0 }, Velocity: { dx: 0, dy: 0 } });`,
    body: "set(others, other, Position, { x: seven }); e.Position.y = 1;",
    mode: "realloc-safe",
    expected: { ...UNTOUCHED, ys: [1, 1] },
  },
  {
    name: "a getter behind an index signature that grows the storage",
    given: "const bag: Record<string, number> = { get size(): number { return grow(5); } };",
    body: `e.Position.x = bag["size"]!;`,
    mode: "realloc-safe",
    expected: { ...UNTOUCHED, xs: [5, 5] },
  },
];

const PLANNED_CASES = GUARDED_LOOPS.flatMap(({ op, open }) =>
  PLANNED_BODIES.map(({ name, given = "", body, mode, expected }) => ({
    name,
    op,
    mode,
    expected,
    source: guardedScenario(`${given}
    ${open}(e) => { ${body} });`),
  })),
);

/** Loops nested in a loop over another storage, whose number field their callback writes. */
const NESTED_CASES = GUARDED_LOOPS.flatMap(({ op, open }) =>
  [
    { write: "o.Position.x = seven;", through: "the outer view" },
    { write: "held.x = seven;", through: "an alias the outer callback declares" },
  ].map(({ write, through }) => ({
    name: `an any written through ${through}, in a nested ${op}`,
    source: guardedScenario(`const others = register(createWorld(), Mover);
    spawn(others, { Position: { x: 0, y: 0 }, Velocity: { dx: 0, dy: 0 } });
    each(others, (o) => {
        const held = o.Position;
        ${open}(e) => { ${write} e.Position.y = held.x; });
    });`),
    expected: { ...UNTOUCHED, ys: [7, 7] },
  })),
);

/**
 * A scenario over one row whose handler returns the type of its `this`. One loop records what
 * `call` gives, then a second one that always compiles records Position.x.
 *
 * @param open - The text of both loop calls up to their callbacks.
 * @param call - The expression that runs the handler.
 * @returns The case file's text after the prelude.
 */
function handlerScenario(open: string, call: string): string {
  return `import { archetype, component, query, ref } from "../src/ecstatic/index.js";

const Handler = component("Handler", { run: ref<(...values: unknown[]) => string>() });

export function scenario(): unknown {
    const world = createWorld();
    const storage = register(world, archetype([Position], [Handler]));
    const run = function (this: unknown): string {
        return typeof this;
    };
    spawn(storage, { Position: { x: 1, y: 0 }, Handler: { run } });
    const seen: unknown[] = [];
    ${open}(e) => { seen.push(${call}); });
    ${open}${READING_CALLBACK}
    return seen;
}
`;
}

/** Scenarios of two loops, only the second of which compiles. */
const KEPT_CASES = [
  ...GUARDED_LOOPS.map(({ op, open }) => ({
    name: `asserted fields as array pattern targets, in ${op}`,
    source: guardedScenario(
      `${open}(e) => { [e.Flags.on!] = [false]; [e.Position.x!] = [9]; });
    ${open}${READING_CALLBACK}`,
    ),
    expected: { ...UNTOUCHED, seen: [9, 9], xs: [9, 9], ons: [false, false] },
  })),
  ...HANDLER_LOOPS.flatMap(({ op, open }) =>
    ["(e.Handler?.run)!()", "(e.Handler?.run)()", "(e.Handler?.run)!`text`"].map((call) => ({
      name: `${call}, in ${op}`,
      source: handlerScenario(open, call),
      expected: ["object", 1],
    })),
  ),
];

describe("a planned loop", () => {
  it.each(PLANNED_CASES)(
    "leaves what the runtime leaves, in the mode it plans, for $name, in $op",
    async ({ source, mode, expected }) => {
      const outcome = await project.runPlanned(source);

      expect(outcome).toStrictEqual({
        modes: [mode],
        results: { runtime: expected, rewritten: expected },
      });
    },
    RUN_TIMEOUT_MS,
  );

  it.each([...KEPT_CASES, ...NESTED_CASES])(
    "keeps the runtime call, beside a loop it compiles, for $name",
    async ({ source, expected }) => {
      const outcome = await project.runPlanned(source);

      expect(outcome).toStrictEqual({
        modes: ["realloc-safe"],
        results: { runtime: expected, rewritten: expected },
      });
    },
    RUN_TIMEOUT_MS,
  );
});
