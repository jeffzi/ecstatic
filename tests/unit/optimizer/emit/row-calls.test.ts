import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Rule } from "../../../../src/plugin/optimizer/emit/catalog.js";
import { closeProject, SPAWN_TIMEOUT_MS } from "../project.js";
import {
  CASE_PRELUDE,
  EmitProject,
  everyMode,
  everyRun,
  RUN_TIMEOUT_MS,
  type RunCase,
} from "./emit-project.js";

let project: EmitProject;

beforeAll(async () => {
  project = await EmitProject.open();
}, SPAWN_TIMEOUT_MS);

afterAll(() => closeProject(project.session));

/**
 * Opens every case: the ops and components the shared prelude lacks, and `dump`, which reads each
 * live row of a Guarded storage from its columns as `[x, y, on, mask, hp, up, level]`. The mask bit
 * of Shield is 1 and that of Boost 2. No archetype holds Ghost. Sheet has a field of each kind, and
 * `sheets` reads it from each entity of `ids`.
 */
const ROW_PRELUDE = `import { archetype, component, type EachFilter, type EntityId, hasAny, ref, set } from "../src/ecstatic/index.js";
import { Boost, Guarded } from "./schema.js";

const Ghost = component("Ghost", { hp: 0 });
const Sheet = component("Sheet", { count: 0, lit: false, text: "", held: ref<string>() });
const Sheeted = archetype([Sheet]);

function sheets(storage: Storage<typeof Sheeted>, ids: readonly EntityId[]): unknown[][] {
    return ids.map((id) => [get(storage, id, Sheet.count), get(storage, id, Sheet.lit), get(storage, id, Sheet.text), get(storage, id, Sheet.held) ?? "unset"]);
}

function dump(storage: Storage<typeof Guarded>): unknown[][] {
    const position = storage.columns.get(Position)!;
    const flags = storage.columns.get(Flags)!;
    const shield = storage.columns.get(Shield)!;
    const columns = [position["x"]!, position["y"]!, flags["on"]!, storage.mask, shield["hp"]!, shield["up"]!, shield["level"]!];
    return Array.from({ length: storage.n }, (_, row) => columns.map((column) => column[row]));
}
`;

/** What stands for the call's first argument in a case source. */
const HANDLE = "HANDLE";

/** The forms of a call, each named as its first argument. */
const FORMS = [{ form: "storage" }, { form: "world" }] as const;

/** A scenario with the rules its in-loop calls apply, beside the world form's own. */
interface RowCase extends RunCase {
  readonly rules: readonly Rule[];
}

/** `source` as a case file's text after the shared prelude, its calls taking `handle` first. */
function rowSource(source: string, handle = "world"): string {
  return ROW_PRELUDE + source.replaceAll(HANDLE, handle);
}

/** The rules of in-loop calls the rewrite of `source` applies, in catalog order. */
async function rowRules(source: string): Promise<Rule[]> {
  const { applied } = await project.rewrite(CASE_PRELUDE + source);
  return applied.filter((rule) => rule.startsWith("row-"));
}

/** The {@link rowRules} of `text`, and what its scenario returns in every setting. */
async function rewriteAndRun(text: string) {
  const applied = await rowRules(text);
  const results = await project.runEverySetting(text);
  return { applied, results };
}

/**
 * A scenario over the two Guarded rows of `guarded`, visited in the order x = 2 then x = 1.
 *
 * @param lines - The statements of the loop body, which gather `trace`.
 * @returns The case source, whose scenario returns `trace` with every row as the pass leaves it.
 */
function tracing(...lines: readonly string[]): string {
  const body = lines.map((line) => `        ${line}\n`).join("");
  return `export function scenario(): unknown {
    const { world, storage } = guarded();
    let trace = "";
    each(storage, (e) => {
${body}    });
    return { trace, rows: dump(storage) };
}
`;
}

/** The rows {@link tracing} starts from. */
const FIRST_ROW = [1, 0, 1, 3, 5, 1, 2];
const SECOND_ROW = [2, 0, 0, 0, 0, 0, 0];

const PRESENCE_CASES: readonly RowCase[] = [
  {
    name: "has and hasAny test the named components of the row",
    source: `export function scenario(): unknown {
    const { world, storage } = guarded();
    spawn(storage, { Boost: true });
    let trace = "";
    each(storage, (e) => {
        trace += \`\${has(HANDLE, e.id, Shield)},\${has(HANDLE, e.id, [Shield, Boost])},\${hasAny(HANDLE, e.id, [Shield, Boost])};\`;
    });
    return trace;
}
`,
    rules: ["row-has", "row-has-array", "row-has-any"],
    expected: "false,false,true;false,false,false;true,true,true;",
  },
  {
    name: "a later read of the slot sees enable and disable",
    source: tracing(
      "if (e.Shield) disable(HANDLE, e.id, Shield);",
      "else enable(HANDLE, e.id, Shield);",
      'trace += e.Shield ? "on;" : "off;";',
    ),
    rules: ["row-enable", "row-disable"],
    expected: {
      trace: "on;off;",
      rows: [
        [1, 0, 1, 2, 5, 1, 2],
        [2, 0, 0, 1, 0, 0, 0],
      ],
    },
  },
  {
    name: "enable with values writes the listed fields",
    source: tracing(
      "enable(HANDLE, e.id, Shield, { hp: e.Position.x + 10, up: e.Position.x > 1 });",
    ),
    rules: ["row-enable-values"],
    expected: {
      trace: "",
      rows: [
        [1, 0, 1, 3, 11, 0, 2],
        [2, 0, 0, 1, 12, 1, 0],
      ],
    },
  },
  {
    name: "a filtered pass of the same loop sees enable and disable",
    source: `export function scenario(): unknown {
    const { world, storage } = guarded();
    const lower = (): number => {
        let visits = 0;
        each(storage, { all: [Shield] }, (e) => {
            visits += 1;
            disable(HANDLE, e.id, Shield);
        });
        return visits;
    };
    const raise = (): number => {
        let visits = 0;
        each(storage, { none: [Shield] }, (e) => {
            visits += 1;
            enable(HANDLE, e.id, Shield);
        });
        return visits;
    };
    return [lower(), lower(), raise(), raise(), lower()];
}
`,
    rules: ["row-enable", "row-disable"],
    expected: [1, 0, 2, 0, 2],
  },
];

const ACCESS_CASES: readonly RowCase[] = [
  {
    name: "get reads number fields as numbers and boolean fields as booleans",
    source: tracing(
      "trace += `${get(HANDLE, e.id, Position.x)},${get(HANDLE, e.id, Flags.on)}`;",
      "if (e.Shield) trace += `,${get(HANDLE, e.id, Shield.hp)},${get(HANDLE, e.id, Shield.up)}`;",
      'trace += ";";',
    ),
    rules: ["row-get-required", "row-get-optional"],
    expected: { trace: "2,false;1,true,5,true;", rows: [FIRST_ROW, SECOND_ROW] },
  },
  {
    name: "set stores what the runtime stores in a number and a boolean column",
    source: tracing(
      "set(HANDLE, e.id, Position.x, e.Position.x + 10);",
      "set(HANDLE, e.id, Flags.on, e.Position.x === 12);",
      "if (e.Shield) {",
      "    set(HANDLE, e.id, Shield.hp, 7);",
      "    set(HANDLE, e.id, Shield.up, false);",
      "}",
    ),
    rules: ["row-set-required", "row-set-optional"],
    expected: {
      trace: "",
      rows: [
        [11, 0, 0, 3, 7, 0, 2],
        [12, 0, 1, 0, 0, 0, 0],
      ],
    },
  },
  {
    name: "set encodes a value a cast types as boolean as the runtime does",
    source: tracing("set(HANDLE, e.id, Flags.on, 1 as unknown as boolean);"),
    rules: ["row-set-required"],
    expected: {
      trace: "",
      rows: [
        [1, 0, 0, 3, 5, 1, 2],
        [2, 0, 0, 0, 0, 0, 0],
      ],
    },
  },
  {
    name: "set with a record evaluates every value before it writes one",
    source: tracing(
      "set(HANDLE, e.id, Position, {",
      '    y: ((trace += "y"), get(HANDLE, e.id, Position.x)),',
      '    x: ((trace += "x;"), get(HANDLE, e.id, Position.y) + 5),',
      "});",
      "set(HANDLE, e.id, Flags, { on: e.Position.y === 2 });",
    ),
    rules: ["row-get-required", "row-set-record"],
    expected: {
      trace: "yx;yx;",
      rows: [
        [5, 1, 0, 3, 5, 1, 2],
        [5, 2, 1, 0, 0, 0, 0],
      ],
    },
  },
  {
    name: "set with a record that writes a key twice evaluates both values and keeps the last",
    source: tracing(
      'set(HANDLE, e.id, Position, { x: ((trace += "a"), 7), y: ((trace += "b"), 8), x: ((trace += "c;"), 9) });',
    ),
    rules: ["row-set-record"],
    expected: {
      trace: "abc;abc;",
      rows: [
        [9, 8, 1, 3, 5, 1, 2],
        [9, 8, 0, 0, 0, 0, 0],
      ],
    },
  },
  {
    name: "set with an empty record writes nothing, whether or not the component is enabled",
    source: tracing("set(HANDLE, e.id, Shield, {});", 'trace += "after;";'),
    rules: ["row-set-record"],
    expected: { trace: "after;after;", rows: [FIRST_ROW, SECOND_ROW] },
  },
  {
    name: "calls nest in the values of others in a body that runs under a filter known only at run time",
    source: `export function scenario(): unknown {
    const { world, storage } = guarded();
    const pass = (filter: EachFilter): void => {
        each(storage, filter, (e) => {
            set(HANDLE, e.id, Position.y, get(HANDLE, e.id, Position.x) + get(HANDLE, e.id, Position.y) + (has(HANDLE, e.id, Shield) ? 10 : 20));
        });
    };
    pass({});
    pass({ all: [Shield] });
    return dump(storage);
}
`,
    rules: ["row-has", "row-get-required", "row-set-required"],
    expected: [
      [1, 22, 1, 3, 5, 1, 2],
      [2, 22, 0, 0, 0, 0, 0],
    ],
  },
];

/** A scenario over two Sheet rows whose `count` is 0 then 1: the body runs `line`, then every field is read. */
function sheetSource(line: string): string {
  return `export function scenario(): unknown {
    const world = createWorld();
    const storage = register(world, Sheeted);
    const ids = [
        spawn(storage, { Sheet: { count: 0, lit: true, text: "kept", held: "kept" } }),
        spawn(storage, { Sheet: { count: 1, lit: true, text: "kept", held: "kept" } }),
    ];
    const given: readonly { count?: number; lit?: boolean; text?: string; held?: string }[] = [
        {},
        { count: 5, lit: false, text: "new", held: "new" },
    ];
    each(storage, (e) => {
        const next = given[e.Sheet.count]!;
        ${line}
    });
    return sheets(storage, ids);
}
`;
}

const UNDEFINED_CASES: readonly RowCase[] = [
  {
    name: "set with a record keeps the field of any kind whose value is undefined",
    source: sheetSource(
      "set(HANDLE, e.id, Sheet, { count: next.count!, lit: next.lit!, text: next.text!, held: next.held });",
    ),
    rules: ["row-set-record"],
    expected: [
      [0, true, "kept", "kept"],
      [5, false, "new", "new"],
    ],
  },
  {
    name: "set with a record evaluates an undefined value in its turn and writes the others",
    source: tracing(
      "set(HANDLE, e.id, Position, {",
      '    y: ((trace += "y"), undefined as unknown as number),',
      '    x: ((trace += "x;"), 7),',
      "});",
    ),
    rules: ["row-set-record"],
    expected: {
      trace: "yx;yx;",
      rows: [
        [7, 0, 1, 3, 5, 1, 2],
        [7, 0, 0, 0, 0, 0, 0],
      ],
    },
  },
  {
    name: "set with a record whose last value for a key written twice is undefined keeps the field",
    source: tracing("set(HANDLE, e.id, Position, { x: 7, y: 8, x: undefined });"),
    rules: ["row-set-record"],
    expected: {
      trace: "",
      rows: [
        [1, 8, 1, 3, 5, 1, 2],
        [2, 8, 0, 0, 0, 0, 0],
      ],
    },
  },
  {
    name: "set of one field to undefined clears a ref",
    source: sheetSource("set(HANDLE, e.id, Sheet.held, next.held);"),
    rules: ["row-set-required"],
    expected: [
      [0, true, "kept", "unset"],
      [1, true, "kept", "new"],
    ],
  },
];

const VALUE_CASES: readonly RowCase[] = [
  {
    name: "set, enable, and disable used as a value give undefined",
    source: tracing(
      "trace += `${enable(HANDLE, e.id, Shield)},${enable(HANDLE, e.id, Shield, { hp: 3 })},`;",
      "trace += `${set(HANDLE, e.id, Position.y, 3)},${set(HANDLE, e.id, Flags.on, true)},`;",
      "trace += `${set(HANDLE, e.id, Shield.hp, 4)},${set(HANDLE, e.id, Position, { y: 5 })},`;",
      "trace += `${set(HANDLE, e.id, Position, {})},${disable(HANDLE, e.id, Shield)};`;",
    ),
    rules: [
      "row-enable",
      "row-enable-values",
      "row-disable",
      "row-set-required",
      "row-set-optional",
      "row-set-record",
    ],
    expected: {
      trace: `${Array.from({ length: 8 }, () => "undefined").join(",")};`.repeat(2),
      rows: [
        [1, 5, 1, 2, 4, 1, 2],
        [2, 5, 1, 0, 4, 0, 0],
      ],
    },
  },
];

const CALL_CASES: readonly RowCase[] = [
  ...PRESENCE_CASES,
  ...ACCESS_CASES,
  ...UNDEFINED_CASES,
  ...VALUE_CASES,
];

/** A scenario whose loop throws or finishes: the body runs `line`, and `trace` is whatever it left. */
function throwing(line: string): string {
  return `export function scenario(): unknown {
    const { world, storage, ids } = guarded();
    disable(storage, ids[0]!, Shield);
    let trace = "";
    let outcome = "returned";
    try {
        each(storage, (e) => {
            ${line}
        });
    } catch (error) {
        outcome = error instanceof Error ? error.message : "thrown";
    }
    return { outcome, trace, rows: dump(storage) };
}
`;
}

/** The first row once its Shield is disabled. */
const LOWERED_ROW = [1, 0, 1, 2, 5, 1, 2];

/** A scenario that throws the not-enabled error with checks on, and what it returns with them stripped. */
interface DisabledCase {
  readonly name: string;
  readonly line: string;
  readonly rules: readonly Rule[];
  /** What `trace` holds when the call throws. */
  readonly checkedTrace?: string;
  readonly stripped: { readonly trace: string; readonly rows: readonly (readonly number[])[] };
}

const DISABLED_CASES: readonly DisabledCase[] = [
  {
    name: "get",
    line: "trace += `${get(HANDLE, e.id, Shield.hp)},${get(HANDLE, e.id, Shield.up)};`;",
    rules: ["row-get-optional"],
    stripped: { trace: "0,false;5,true;", rows: [LOWERED_ROW, SECOND_ROW] },
  },
  {
    name: "set with a record, once every value is evaluated",
    line: 'set(HANDLE, e.id, Shield, { hp: ((trace += "h"), 9), up: ((trace += "u;"), false) });',
    rules: ["row-set-record"],
    checkedTrace: "hu;",
    stripped: {
      trace: "hu;hu;",
      rows: [
        [1, 0, 1, 2, 9, 0, 2],
        [2, 0, 0, 0, 9, 0, 0],
      ],
    },
  },
  {
    name: "set with a record whose every value is undefined",
    line: "set(HANDLE, e.id, Shield, { hp: undefined, up: undefined });",
    rules: ["row-set-record"],
    stripped: { trace: "", rows: [LOWERED_ROW, SECOND_ROW] },
  },
  {
    name: "set whose own value disables the component",
    line: "enable(storage, e.id, Shield); set(HANDLE, e.id, Shield.hp, (disable(storage, e.id, Shield), 7));",
    rules: ["row-enable", "row-disable", "row-set-optional"],
    stripped: {
      trace: "",
      rows: [
        [1, 0, 1, 2, 7, 1, 2],
        [2, 0, 0, 0, 7, 0, 0],
      ],
    },
  },
];

/** The statements naming each op variant, on the world `target`. */
function everyOpOn(target: string): string {
  return `        trace += \`\${has(${target}, e.id, Shield)},\${has(${target}, e.id, [Shield, Boost])},\${hasAny(${target}, e.id, [Shield, Boost])};\`;
        enable(${target}, e.id, Boost);
        enable(${target}, e.id, Shield, { level: 4 });
        trace += \`\${get(${target}, e.id, Position.x)},\${get(${target}, e.id, Shield.hp)};\`;
        set(${target}, e.id, Position.x, 30);
        set(${target}, e.id, Shield.hp, 31);
        set(${target}, e.id, Position, { y: 32 });
        disable(${target}, e.id, Boost);
`;
}

/** The rules of every op variant. */
const OP_RULES: readonly Rule[] = [
  "row-has",
  "row-has-array",
  "row-has-any",
  "row-enable",
  "row-enable-values",
  "row-disable",
  "row-get-required",
  "row-get-optional",
  "row-set-required",
  "row-set-optional",
  "row-set-record",
];

/**
 * A scenario over two worlds whose Guarded storages hold entities of the same ids, the world of its
 * calls changing from row to row.
 */
const CHANGING_WORLD_SOURCE = `export function scenario(): unknown {
    const { world, storage } = guarded();
    const other = createWorld();
    const others = register(other, Guarded);
    spawn(others, { Position: { x: 21, y: 0 }, Shield: { hp: 22 } });
    spawn(others, { Position: { x: 23, y: 0 }, Shield: { hp: 24 } });
    let trace = "";
    let own = false;
    each(storage, (e) => {
        own = !own;
${everyOpOn("(own ? world : other)")}    });
    return { trace, rows: dump(storage), others: dump(others) };
}
`;

/**
 * Each op variant with every argument recording its evaluation in `trace`, and what the arguments
 * past the first record.
 */
const ORDERED_OPS = [
  { op: 'has(HANDLE, e.id, ((trace += "c"), Shield));', operands: "c" },
  { op: 'has(HANDLE, e.id, [((trace += "c"), Shield), ((trace += "d"), Boost)]);', operands: "cd" },
  {
    op: 'hasAny(HANDLE, e.id, [((trace += "c"), Boost), ((trace += "d"), Shield)]);',
    operands: "cd",
  },
  { op: 'enable(HANDLE, e.id, ((trace += "c"), Shield));', operands: "c" },
  {
    op: 'enable(HANDLE, e.id, ((trace += "c"), Shield), ((trace += "v"), { hp: 1 }));',
    operands: "cv",
  },
  { op: 'get(HANDLE, e.id, ((trace += "c"), Position).x);', operands: "c" },
  { op: 'get(HANDLE, e.id, ((trace += "c"), Shield).hp);', operands: "c" },
  { op: 'set(HANDLE, e.id, ((trace += "c"), Position).x, ((trace += "v"), 1));', operands: "cv" },
  { op: 'set(HANDLE, e.id, ((trace += "c"), Shield).hp, ((trace += "v"), 1));', operands: "cv" },
  {
    op: 'set(HANDLE, e.id, ((trace += "c"), Shield), { hp: ((trace += "v"), 1), up: ((trace += "u"), true) });',
    operands: "cvu",
  },
  { op: 'disable(HANDLE, e.id, ((trace += "c"), Shield));', operands: "c" },
] as const;

/** What one loop over lying calls leaves: how it ended, its trace, and each row as `mask:hp`. */
type LyingOutcome = readonly [outcome: string, trace: string, rows: string];

/** A call that names its component by `lie`, whose type claims Shield, over rows `2:5` and `0:0`. */
interface LyingCall {
  readonly line: string;
  /** What the runtime call leaves, which the rewrite leaves too with checks on. */
  readonly real: LyingOutcome;
  /** What the rewrite leaves with checks stripped, acting on the storage's Shield. */
  readonly stripped: LyingOutcome;
}

/** The descriptor a cast hides behind Shield's type, the calls through it, and their rules. */
interface LyingCase {
  readonly name: string;
  readonly actual: string;
  readonly rules: readonly Rule[];
  readonly calls: readonly LyingCall[];
}

/** The rows a lying call that changes nothing leaves. */
const UNTOUCHED = "2:5 0:0";

/** Lying calls of has and hasAny. */
const LYING_TESTS = [
  "has(HANDLE, e.id, lie)",
  "has(HANDLE, e.id, [Boost, lie])",
  "hasAny(HANDLE, e.id, [lie])",
].map((call) => `trace += \`\${${call}};\`;`);

/** What each of `lines` leaves when the runtime throws an error naming `name` before the call has an effect. */
function rejected(name: string, lines: Readonly<Record<string, LyingOutcome>>): LyingCall[] {
  return Object.entries(lines).map(([line, stripped]) => ({
    line,
    real: [expect.stringContaining(name), "", UNTOUCHED],
    stripped,
  }));
}

const LYING_CASES: readonly LyingCase[] = [
  {
    name: "another component the storage holds",
    actual: "Boost",
    rules: ["row-has", "row-has-array", "row-has-any", "row-enable", "row-disable"],
    calls: [
      ...LYING_TESTS.map((line): LyingCall => ({
        line,
        real: ["returned", "false;true;", UNTOUCHED],
        stripped: ["returned", "false;false;", UNTOUCHED],
      })),
      {
        line: "enable(HANDLE, e.id, lie);",
        real: ["returned", "", "2:5 2:0"],
        stripped: ["returned", "", "3:5 1:0"],
      },
      {
        line: "disable(HANDLE, e.id, lie);",
        real: ["returned", "", "0:5 0:0"],
        stripped: ["returned", "", UNTOUCHED],
      },
    ],
  },
  {
    name: "a component the storage lacks",
    actual: "Ghost",
    rules: ["row-enable-values", "row-get-optional", "row-set-optional", "row-set-record"],
    calls: [
      ...rejected("Ghost", {
        "enable(HANDLE, e.id, lie, { hp: 1 });": ["returned", "", "3:1 1:1"],
        "set(HANDLE, e.id, lie.hp, 9);": ["returned", "", "2:9 0:9"],
        "set(HANDLE, e.id, lie, { hp: 9 });": ["returned", "", "2:9 0:9"],
      }),
      {
        line: "trace += `${get(HANDLE, e.id, lie.hp)};`;",
        real: [expect.stringContaining("Ghost"), "", UNTOUCHED],
        stripped: ["returned", "0;5;", UNTOUCHED],
      },
    ],
  },
];

/** A scenario running each of `lines` in a loop of its own, `lie` standing for the descriptor `actual`. */
function lyingSource(actual: string, lines: readonly string[]): string {
  const loops = lines.map(
    (line) => `    {
        const { world, storage, ids } = guarded();
        disable(storage, ids[0]!, Shield);
        let trace = "";
        const outcome = attempt(() => {
            each(storage, (e) => {
                ${line}
            });
        });
        outcomes.push([outcome, trace, dump(storage).map((row) => \`\${row[3]}:\${row[4]}\`).join(" ")]);
    }
`,
  );
  return `const lie = ${actual} as unknown as typeof Shield;

function attempt(run: () => void): string {
    try {
        run();
        return "returned";
    } catch (error) {
        return error instanceof Error ? error.message : "thrown";
    }
}

export function scenario(): unknown {
    const outcomes: unknown[] = [];
${loops.join("")}    return outcomes;
}
`;
}

/** Reads and writes Position through a cast that hides Scale, which the storage holds too. */
const LYING_FIELD_SOURCE = `const lie = Scale as unknown as typeof Position;

export function scenario(): unknown {
    const world = createWorld();
    const storage = register(world, Sized);
    const id = spawn(storage, { Position: { x: 1, y: 2 }, Scale: { x: 3, y: 4 } });
    let trace = "";
    each(storage, (e) => {
        trace += \`\${get(HANDLE, e.id, lie.x)}\`;
        set(HANDLE, e.id, lie.x, 5);
        set(HANDLE, e.id, lie, { y: 6 });
    });
    return [trace, get(storage, id, Position.x), get(storage, id, Position.y), get(storage, id, Scale.x), get(storage, id, Scale.y)];
}
`;

/** Counts the reads of the global `NDEBUG` in a pass over two rows, then over three, and returns whether they are equal. */
const GATE_READS_SOURCE = `export function scenario(): unknown {
    const { world, storage } = guarded();
    let reads = 0;
    const pass = () => {
        reads = 0;
        each(storage, (e) => {
            enable(HANDLE, e.id, Shield);
            set(HANDLE, e.id, Shield.hp, 1);
        });
        return reads;
    };
    const value: unknown = Reflect.get(globalThis, "NDEBUG");
    Object.defineProperty(globalThis, "NDEBUG", { configurable: true, get: () => { reads += 1; return false; } });
    const overTwo = pass();
    spawn(storage, { Position: { x: 3 } });
    const same = pass() === overTwo;
    Object.defineProperty(globalThis, "NDEBUG", { value });
    return same;
}
`;

/** `rules` as calls in `form` apply them: only the world form rewrites `get`, and it adds its own rule. */
function rulesIn(form: "storage" | "world", rules: readonly Rule[]): readonly Rule[] {
  return form === "world"
    ? [...rules, "row-world-form"]
    : rules.filter((rule) => !rule.startsWith("row-get-"));
}

/** The result of a run whose runtime and rewritten scenarios differ. */
function runtimeAndModes(runtime: unknown, rewritten: unknown): object {
  return { ...everyMode(rewritten), runtime };
}

describe("EmitFile", () => {
  describe("inline", () => {
    describe("when the body calls ops on the current entity", () => {
      it.each(CALL_CASES)(
        "leaves what the runtime calls leave: $name",
        async ({ source, rules, expected }) => {
          const text = rowSource(source);

          const { applied, results } = await rewriteAndRun(text);

          expect(applied).toStrictEqual(rulesIn("world", rules));
          expect(results).toStrictEqual(everyRun(expected));
        },
        RUN_TIMEOUT_MS,
      );

      it.each(DISABLED_CASES)(
        "rejects a disabled component with checks on only: $name",
        async ({ line, rules, checkedTrace = "", stripped }) => {
          const text = rowSource(throwing(line));

          const { applied, results } = await rewriteAndRun(text);

          expect(applied).toStrictEqual(rulesIn("world", rules));
          expect(results).toStrictEqual({
            checked: everyMode({
              outcome: expect.stringContaining("Shield"),
              trace: checkedTrace,
              rows: [LOWERED_ROW, SECOND_ROW],
            }),
            stripped: everyMode({ outcome: "returned", ...stripped }),
          });
        },
        RUN_TIMEOUT_MS,
      );

      it(
        "rejects a record naming an unknown field whose value is undefined",
        async () => {
          const text = rowSource(throwing("set(HANDLE, e.id, Position, { banana: undefined });"));

          const results = await project.runEverySetting(text);

          expect(results).toStrictEqual(
            everyRun({
              outcome: expect.stringContaining("banana"),
              trace: "",
              rows: [LOWERED_ROW, SECOND_ROW],
            }),
          );
        },
        RUN_TIMEOUT_MS,
      );

      it(
        "a call whose world changes from row to row acts on the world of each",
        async () => {
          const text = rowSource(CHANGING_WORLD_SOURCE);

          const { applied, results } = await rewriteAndRun(text);

          expect(applied).toStrictEqual(rulesIn("world", OP_RULES));
          expect(results).toStrictEqual(
            everyRun({
              trace: "false,false,false;2,0;true,false,true;21,22;",
              rows: [FIRST_ROW, [30, 32, 0, 1, 31, 0, 4]],
              others: [
                [30, 32, 0, 1, 31, 0, 4],
                [23, 0, 0, 1, 24, 0, 0],
              ],
            }),
          );
        },
        RUN_TIMEOUT_MS,
      );

      it.each([
        { form: "storage", target: "storage", recorded: "" },
        { form: "world", target: '((trace += "w"), world)', recorded: "w" },
      ] as const)(
        "evaluates every argument once, in the order written, in $form form",
        async ({ form, target, recorded }) => {
          const lines = ORDERED_OPS.map(({ op }) => `${op} trace += ";";`);
          const text = rowSource(tracing(...lines), target);
          const trace = ORDERED_OPS.map(({ operands }) => `${recorded}${operands};`).join("");

          const { applied, results } = await rewriteAndRun(text);

          expect(applied).toStrictEqual(rulesIn(form, OP_RULES));
          expect(results).toStrictEqual(
            everyRun({
              trace: trace.repeat(2),
              rows: [
                [1, 0, 1, 2, 1, 1, 2],
                [1, 0, 0, 0, 1, 1, 0],
              ],
            }),
          );
        },
        RUN_TIMEOUT_MS,
      );

      it(
        "reads NDEBUG as often over three rows as over two",
        async () => {
          const text = rowSource(GATE_READS_SOURCE);

          const applied = await rowRules(text);
          const results = await project.runEveryMode(text);

          expect(applied).toStrictEqual(rulesIn("world", ["row-enable", "row-set-optional"]));
          expect(results).toStrictEqual(everyMode(true));
        },
        RUN_TIMEOUT_MS,
      );

      it.each(LYING_CASES)(
        "honors the descriptor a cast hides with checks on only: $name",
        async ({ actual, calls, rules }) => {
          const lines = calls.map(({ line }) => line);
          const text = rowSource(lyingSource(actual, lines));
          const real = calls.map((call) => call.real);

          const { applied, results } = await rewriteAndRun(text);

          expect(applied).toStrictEqual(rulesIn("world", rules));
          expect(results).toStrictEqual({
            checked: everyMode(real),
            stripped: runtimeAndModes(
              real,
              calls.map((call) => call.stripped),
            ),
          });
        },
        RUN_TIMEOUT_MS,
      );

      it.each(FORMS)(
        "reaches the component a cast hides behind a required one with checks on only, in $form form",
        async ({ form }) => {
          const text = rowSource(LYING_FIELD_SOURCE, form);
          const real = ["3", 1, 2, 5, 6];

          const { applied, results } = await rewriteAndRun(text);

          expect(applied).toStrictEqual(
            rulesIn(form, ["row-get-required", "row-set-required", "row-set-record"]),
          );
          expect(results).toStrictEqual({
            checked: everyMode(real),
            stripped: runtimeAndModes(real, [form === "world" ? "1" : "3", 5, 6, 3, 4]),
          });
        },
        RUN_TIMEOUT_MS,
      );
    });
  });
});
