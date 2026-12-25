import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type {
  NodeID,
  RowCall,
  RowComponent,
  RowField,
} from "../../../../src/plugin/optimizer/facts.js";
import { runtimeCopy, runtimeProject, SPAWN_TIMEOUT_MS } from "../project.js";
import { CallbackProject, type Located, nodeText, type Summarized } from "./callback-project.js";

/** Opens every case source: the ops, a world, and functions whose calls are hazard points. */
const OPS_PRELUDE = `import { despawn, despawnMany, destroyWorld, disable, enable, get, has, hasAny, query, set } from "../../src/ecstatic/index.js";
declare function make(): number;
declare function parts(): { size?: number };
const world = createWorld();
`;

/** Files the cases import: storages bound with `const` and `let`, and a second installed runtime. */
const EXTRA_FILES: Readonly<Record<string, string>> = {
  "app/stores.ts": `import { createWorld, register } from "../src/ecstatic/index.js";
import { Enemy } from "./archetypes.js";

export const shared = register(createWorld(), Enemy);
export let swapped = register(createWorld(), Enemy);
`,
  ...runtimeCopy(runtimeProject(), "vendor/ecstatic"),
};

/** A case source whose first loop call is preceded by `declarations`. */
function source(loop: string, declarations = ""): string {
  return `${OPS_PRELUDE}${declarations}${loop}`;
}

/** A case source iterating `enemies`, whose view callback holds `body`. */
function inLoop(body: string, declarations = ""): string {
  return source(`each(enemies, (e) => {\n\t${body}\n});`, declarations);
}

/** A row call with the source text of each node in place of its node ID. */
interface WantCall {
  readonly op: RowCall["op"];
  readonly form?: RowCall["form"];
  readonly handle?: string;
  readonly context?: RowCall["context"];
  readonly call: string;
  /** What the call takes after its entity argument. */
  readonly operand: object;
}

/** A source with the row calls its first loop callback reports, in source order. */
interface ReportedCase {
  readonly name: string;
  readonly source: string;
  readonly want: readonly WantCall[];
}

/** The despawn of the current entity through `handle`. */
function despawnOf(handle: string, form: RowCall["form"] = "storage"): WantCall {
  return { op: "despawn", form, handle, call: `despawn(${handle}, e.id)`, operand: {} };
}

const OPERAND_CASES: readonly ReportedCase[] = [
  {
    name: "has of one component",
    source: inLoop("const held = has(enemies, e.id, Shield);"),
    want: [
      {
        op: "has",
        context: "other-expression",
        call: "has(enemies, e.id, Shield)",
        operand: { argument: "component", components: [{ name: "Shield", node: "Shield" }] },
      },
    ],
  },
  {
    name: "has of an array of components",
    source: inLoop("has(enemies, e.id, [Stunned, Shield]);"),
    want: [
      {
        op: "has",
        call: "has(enemies, e.id, [Stunned, Shield])",
        operand: {
          argument: "array",
          components: [
            { name: "Stunned", node: "Stunned" },
            { name: "Shield", node: "Shield" },
          ],
        },
      },
    ],
  },
  {
    name: "hasAny of an array of components",
    source: inLoop("hasAny(enemies, e.id, [Shield, Stunned]);"),
    want: [
      {
        op: "hasAny",
        call: "hasAny(enemies, e.id, [Shield, Stunned])",
        operand: {
          argument: "array",
          components: [
            { name: "Shield", node: "Shield" },
            { name: "Stunned", node: "Stunned" },
          ],
        },
      },
    ],
  },
  {
    name: "enable without values",
    source: inLoop("enable(enemies, e.id, Shield);"),
    want: [
      {
        op: "enable",
        call: "enable(enemies, e.id, Shield)",
        operand: { component: { name: "Shield", node: "Shield" }, values: undefined },
      },
    ],
  },
  {
    name: "enable with values",
    source: inLoop("enable(enemies, e.id, Shield, { hp: 1 });"),
    want: [
      {
        op: "enable",
        call: "enable(enemies, e.id, Shield, { hp: 1 })",
        operand: { component: { name: "Shield", node: "Shield" }, values: "{ hp: 1 }" },
      },
    ],
  },
  {
    name: "disable of a component bound to a name other than its own",
    source: inLoop("disable(enemies, e.id, Guard);", "const Guard = Shield;\n"),
    want: [
      {
        op: "disable",
        call: "disable(enemies, e.id, Guard)",
        operand: { component: { name: "Shield", node: "Guard" } },
      },
    ],
  },
  {
    name: "set of a field to the value get reads from another",
    source: inLoop("set(enemies, e.id, Position.x, get(enemies, e.id, Velocity.dx));"),
    want: [
      {
        op: "set",
        call: "set(enemies, e.id, Position.x, get(enemies, e.id, Velocity.dx))",
        operand: {
          argument: "field",
          field: {
            name: "x",
            node: "Position.x",
            component: { name: "Position", node: "Position" },
          },
          value: "get(enemies, e.id, Velocity.dx)",
        },
      },
      {
        op: "get",
        context: "other-expression",
        call: "get(enemies, e.id, Velocity.dx)",
        operand: {
          field: {
            name: "dx",
            node: "Velocity.dx",
            component: { name: "Velocity", node: "Velocity" },
          },
        },
      },
    ],
  },
  {
    name: "set of a record with identifier, quoted, and shorthand keys",
    source: inLoop(
      `set(enemies, e.id, Shield, { hp: 1, "active": true, label });`,
      `const label = "banana";\n`,
    ),
    want: [
      {
        op: "set",
        call: `set(enemies, e.id, Shield, { hp: 1, "active": true, label })`,
        operand: {
          argument: "record",
          component: { name: "Shield", node: "Shield" },
          entries: [
            { name: "hp", value: "1" },
            { name: "active", value: "true" },
            { name: "label", value: "label" },
          ],
        },
      },
    ],
  },
  {
    name: "set of an empty record",
    source: inLoop("set(enemies, e.id, Position, {});"),
    want: [
      {
        op: "set",
        call: "set(enemies, e.id, Position, {})",
        operand: {
          argument: "record",
          component: { name: "Position", node: "Position" },
          entries: [],
        },
      },
    ],
  },
];

const FORM_CASES: readonly ReportedCase[] = [
  {
    name: "a storage and an entity behind parentheses and type assertions",
    source: source(
      "each((enemies), (e) => {\n\tdespawn(enemies as typeof enemies, ((e.id) as typeof e.id)!);\n});",
    ),
    want: [
      {
        op: "despawn",
        handle: "enemies as typeof enemies",
        call: "despawn(enemies as typeof enemies, ((e.id) as typeof e.id)!)",
        operand: {},
      },
    ],
  },
  {
    name: "a storage imported from a const",
    source: source(
      "each(shared, (e) => {\n\tdespawn(shared, e.id);\n});",
      `import { shared } from "../stores.js";\n`,
    ),
    want: [despawnOf("shared")],
  },
  {
    name: "a world, whichever storage the loop iterates",
    source: source(
      "each([enemies, marked], (e) => {\n\tdespawn(world, e.id);\n\tdespawn(held.world, e.id);\n});",
      "const held = { world };\n",
    ),
    want: [despawnOf("world", "world"), despawnOf("held.world", "world")],
  },
  {
    name: "the world a query iterates",
    source: source("query(world, [Position], (e) => {\n\tdespawn(world, e.id);\n});"),
    want: [despawnOf("world", "world")],
  },
  {
    name: "an op of the loop's package copy beside one of another copy",
    source: inLoop(
      "vendorDespawn(enemies, e.id);\n\tdespawn(enemies, e.id);",
      `import { despawn as vendorDespawn } from "../../vendor/ecstatic/src/ecstatic/index.js";\n`,
    ),
    want: [despawnOf("enemies")],
  },
];

const UNREPORTED_CASES: readonly { name: string; source: string }[] = [
  {
    name: "a call on an id local",
    source: inLoop("const id = e.id;\n\tdespawn(enemies, id);"),
  },
  {
    name: "a call on a destructured id",
    source: source("each(enemies, ({ id }) => {\n\tdespawn(enemies, id);\n});"),
  },
  {
    name: "a call on the id of a nested loop's view of the same name",
    source: inLoop("each(marked, (e) => {\n\t\tdespawn(enemies, e.id);\n\t});"),
  },
  {
    name: "a call on another property of the view",
    source: inLoop("despawn(enemies, e.Position.x as typeof e.id);"),
  },
  {
    name: "a storage bound with let",
    source: source(
      "each(moving, (e) => {\n\tdespawn(moving, e.id);\n});",
      "let moving = enemies;\n",
    ),
  },
  {
    name: "a storage imported from a let",
    source: source(
      "each(swapped, (e) => {\n\tdespawn(swapped, e.id);\n});",
      `import { swapped } from "../stores.js";\n`,
    ),
  },
  {
    name: "a storage bound as a function parameter",
    source: source(`function run(storage: typeof enemies): void {
	each(storage, (e) => {
		despawn(storage, e.id);
	});
}`),
  },
  {
    name: "a const other than the iterated one",
    source: inLoop("despawn(other, e.id);", "const other = enemies;\n"),
  },
  {
    name: "a storage iterated through an array",
    source: source("each([enemies], (e) => {\n\tdespawn(enemies, e.id);\n});"),
  },
  {
    name: "a handle typed any",
    source: inLoop("despawn(anything, e.id);", "declare const anything: any;\n"),
  },
  {
    name: "a component whose type is a union of components",
    source: inLoop(
      "disable(enemies, e.id, either);",
      "declare const either: typeof Shield | typeof Stunned;\n",
    ),
  },
  {
    name: "a field of a component whose type names none",
    source: inLoop("get(enemies, e.id, loose.x);", "declare const loose: any;\n"),
  },
  {
    name: "a field descriptor held in a variable",
    source: inLoop("get(enemies, e.id, field);", "const field = Position.x;\n"),
  },
  {
    name: "a field written through a descriptor held in a variable",
    source: inLoop("set(enemies, e.id, field, 1);", "const field = Position.x;\n"),
  },
  {
    name: "a field read with a computed key",
    source: inLoop("get(enemies, e.id, Position[axis]);", `const axis = "x";\n`),
  },
  { name: "has of an empty array", source: inLoop("has(world, e.id, []);") },
  {
    name: "hasAny of an array with a spread",
    source: inLoop(
      "hasAny(world, e.id, [Shield, ...others]);",
      "declare const others: [typeof Stunned];\n",
    ),
  },
  {
    name: "hasAny of an array held in a variable",
    source: inLoop("hasAny(world, e.id, both);", "const both = [Shield, Stunned] as const;\n"),
  },
  {
    name: "hasAny of an array with a component the types do not pin",
    source: inLoop(
      "hasAny(world, e.id, [Shield, wide]);",
      "declare const wide: ComponentDescriptor;\n",
    ),
  },
  {
    name: "enable of a record of components",
    source: inLoop("enable(enemies, e.id, { Shield: { hp: 1 } });"),
  },
  {
    name: "disable of an array of components",
    source: inLoop("disable(enemies, e.id, [Shield, Stunned]);"),
  },
  {
    name: "set of a record with a spread",
    source: inLoop("set(enemies, e.id, Position, { x: 1, ...rest });", "const rest = { y: 2 };\n"),
  },
  {
    name: "set of a record with a computed key",
    source: inLoop(`set(enemies, e.id, Position, { ["x"]: 1 });`),
  },
  {
    name: "set of a record with an accessor",
    source: inLoop("set(enemies, e.id, Position, { get x() { return 1; } });"),
  },
  {
    name: "set of a record with a method",
    source: inLoop("set(anyWorld, e.id, Position, { x() {} });", "const anyWorld = world;\n"),
  },
  {
    name: "set of a record with a __proto__ key",
    source: inLoop("set(enemies, e.id, Position, { __proto__: null, x: 1 });"),
  },
  {
    name: "set of a record with a quoted __proto__ key",
    source: inLoop(`set(enemies, e.id, Position, { "__proto__": null, x: 1 });`),
  },
  {
    name: "set of a record held in a variable",
    source: inLoop("set(enemies, e.id, Position, patch);", "const patch = { x: 1 };\n"),
  },
  {
    name: "a call with an argument the op does not take",
    source: inLoop(
      "// @ts-expect-error -- the surplus argument still runs\n\tdespawn(enemies, e.id, make());",
    ),
  },
  {
    name: "a call without its component",
    source: inLoop("// @ts-expect-error -- the call still parses\n\tdisable(enemies, e.id);"),
  },
  {
    name: "a call whose last argument is a spread",
    source: inLoop(
      "set(enemies, e.id, Position.x, ...values);",
      "declare const values: [number];\n",
    ),
  },
  { name: "an optional call", source: inLoop("despawn?.(enemies, e.id);") },
];

/** When a row call runs relative to the hazard points and loops of its callback. */
interface WantRun {
  readonly hazardBefore: boolean;
  readonly repeats: boolean;
  readonly nested: boolean;
}

/** A row call that runs once per row, with no hazard point before it, with `overrides` applied. */
function run(overrides: Partial<WantRun> = {}): WantRun {
  return { hazardBefore: false, repeats: false, nested: false, ...overrides };
}

/** A source whose first loop callback holds one row call, with when that call runs. */
interface RunCase {
  readonly name: string;
  readonly source: string;
  readonly want: WantRun;
}

const RUN_CASES: readonly RunCase[] = [
  {
    name: "before the hazard point",
    source: inLoop("despawn(enemies, e.id);\n\tmake();"),
    want: run(),
  },
  {
    name: "after a hazard point",
    source: inLoop("make();\n\tdespawn(enemies, e.id);"),
    want: run({ hazardBefore: true }),
  },
  {
    name: "after a hazard point in its own arguments",
    source: inLoop("set(enemies, e.id, Position.x, make());"),
    want: run({ hazardBefore: true }),
  },
  {
    name: "as a hazard point itself, reading values typed any",
    source: inLoop("enable(enemies, e.id, Shield, loose);", "declare const loose: any;\n"),
    want: run({ hazardBefore: true }),
  },
  {
    name: "before the hazard call it is an argument of",
    source: inLoop("visit(has(enemies, e.id, Shield));"),
    want: run(),
  },
  {
    name: "before the constructor call it is an argument of",
    source: inLoop("new Box(get(enemies, e.id, Position.x));", "declare const Box: any;\n"),
    want: run(),
  },
  {
    name: "in the branch the hazard point's branch excludes",
    source: inLoop("if (e.id > 2) make();\n\telse despawn(enemies, e.id);"),
    want: run(),
  },
  {
    name: "in a branch after the hazard point of its test",
    source: inLoop("if (make()) e.id;\n\telse despawn(enemies, e.id);"),
    want: run({ hazardBefore: true }),
  },
  {
    name: "in the conditional operand the hazard point's operand excludes",
    source: inLoop("e.id > 2 ? make() : despawn(enemies, e.id);"),
    want: run(),
  },
  {
    name: "in a loop, in the branch the hazard point's branch excludes",
    source: inLoop(`while (e.id > 0) {
		if (e.id > 2) make();
		else despawn(enemies, e.id);
	}`),
    want: run({ hazardBefore: true, repeats: true }),
  },
  {
    name: "in a loop's initializer, before the hazard point of its body",
    source: inLoop("for (let i = get(enemies, e.id, Position.x); i < 2; i++) make();"),
    want: run(),
  },
  {
    name: "in the source a loop iterates",
    source: inLoop("for (const c of String(has(enemies, e.id, Shield))) make();"),
    want: run(),
  },
  {
    name: "in a loop that ends before the hazard point",
    source: inLoop("for (let i = 0; i < 2; i++) despawn(enemies, e.id);\n\tmake();"),
    want: run({ repeats: true }),
  },
  {
    name: "in a loop whose earlier turn runs the hazard point written after it",
    source: inLoop("do {\n\t\tdespawn(enemies, e.id);\n\t\tmake();\n\t} while (e.id > 0);"),
    want: run({ hazardBefore: true, repeats: true }),
  },
  {
    name: "in a switch clause before the hazard point of a later clause's body",
    source: inLoop(`switch (e.id) {
		case 1:
			despawn(enemies, e.id);
			break;
		default:
			make();
	}`),
    want: run(),
  },
  {
    name: "in a default clause, after the hazard point of a later clause's test",
    source: inLoop(`switch (e.id) {
		default:
			despawn(enemies, e.id);
			break;
		case make():
	}`),
    want: run({ hazardBefore: true }),
  },
  {
    name: "in the default of a declared pattern whose source is a hazard point",
    source: inLoop("const { size = get(enemies, e.id, Position.x) } = parts();"),
    want: run({ hazardBefore: true }),
  },
  {
    name: "in the default of an assigned pattern whose source is a hazard point",
    source: inLoop("({ size = get(enemies, e.id, Position.x) } = parts());", "let size = 0;\n"),
    want: run({ hazardBefore: true }),
  },
  {
    name: "in the default of an assigned pattern, after the read of its source",
    source: inLoop(
      "({ size = get(enemies, e.id, Position.x) } = source);",
      "let size = 0;\ndeclare const source: { size?: number };\n",
    ),
    want: run({ hazardBefore: true }),
  },
  {
    name: "in the source of an assigned pattern",
    source: inLoop("({ size } = { size: get(enemies, e.id, Position.x) });", "let size = 0;\n"),
    want: run(),
  },
  {
    name: "in the source of a declared pattern whose reads are hazard points",
    source: inLoop("const { size } = { size: get(enemies, e.id, Position.x) } as any;"),
    want: run(),
  },
  {
    name: "in a static initializer, after the hazard point of a later member's key",
    source: inLoop(`class Probe {
		static held = has(enemies, e.id, Shield);
		static [String(make())] = 0;
	}`),
    want: run({ hazardBefore: true }),
  },
  {
    name: "in a nested function, which runs at a time the callback does not fix",
    source: inLoop("const later = () => {\n\t\tdespawn(enemies, e.id);\n\t};"),
    want: run({ hazardBefore: true, nested: true }),
  },
  {
    name: "in an instance field, which runs when the class is constructed",
    source: inLoop("class Probe {\n\t\theld = has(enemies, e.id, Shield);\n\t}"),
    want: run({ hazardBefore: true, nested: true }),
  },
];

const COUNT_CASES: readonly { name: string; source: string; want: number }[] = [
  {
    name: "each removing op, whatever it names and in nested functions",
    source: inLoop(
      "despawn(enemies, e.id);\n\tdespawnMany(marked);\n\tconst later = () => destroyWorld(world);",
    ),
    want: 3,
  },
  {
    name: "an op of another package copy",
    source: inLoop(
      "vendorMany(enemies);",
      `import { despawnMany as vendorMany } from "../../vendor/ecstatic/src/ecstatic/index.js";\n`,
    ),
    want: 1,
  },
  {
    name: "a despawn in a callback that binds no view",
    source: source("each(enemies, () => {\n\tdespawn(world, xs.length as never);\n});"),
    want: 1,
  },
  {
    name: "no op that removes entities",
    source: inLoop("disable(enemies, e.id, Stunned);"),
    want: 0,
  },
];

/** One row call beside a block-scoped `NDEBUG`, then one in its scope. */
const NDEBUG_SOURCE = inLoop(
  "disable(enemies, e.id, Shield);\n\t{\n\t\tconst NDEBUG = false;\n\t\tdisable(enemies, e.id, Stunned);\n\t}",
);

/** Calls whose types take more queries to read the earlier the call is written. */
const ORDER_SOURCE = inLoop(
  "set(world, e.id, Shield, { hp: 1 });\n\tenable(enemies, e.id, Shield);\n\tdespawn(enemies, e.id);",
);

const project = new CallbackProject(
  [],
  [
    ...[...OPERAND_CASES, ...FORM_CASES, ...UNREPORTED_CASES, ...RUN_CASES, ...COUNT_CASES].map(
      (row) => row.source,
    ),
    NDEBUG_SOURCE,
    ORDER_SOURCE,
  ],
  EXTRA_FILES,
);

beforeAll(() => project.open(), SPAWN_TIMEOUT_MS);

afterAll(() => project.close());

/** What `call` takes after its entity argument, with `text` applied to each node ID. */
function operandOf(call: RowCall, text: (id: NodeID) => string): object {
  const component = ({ name, node }: RowComponent) => ({ name, node: text(node) });
  const field = (read: RowField) => ({
    name: read.name,
    node: text(read.node),
    component: component(read.component),
  });
  switch (call.op) {
    case "has":
    case "hasAny":
      return { argument: call.argument, components: call.components.map(component) };
    case "enable":
      return {
        component: component(call.component),
        values: call.values === undefined ? undefined : text(call.values),
      };
    case "disable":
      return { component: component(call.component) };
    case "get":
      return { field: field(call.field) };
    case "set":
      return call.argument === "field"
        ? { argument: call.argument, field: field(call.field), value: text(call.value) }
        : {
            argument: call.argument,
            component: component(call.component),
            entries: call.entries.map(({ name, value }) => ({ name, value: text(value) })),
          };
    default:
      return {};
  }
}

/** The row calls of a callback, with the source text of each node in place of its ID. */
function describedCalls(located: Located, { callback, table }: Summarized): WantCall[] {
  const text = (id: NodeID) => nodeText(located, table, id);
  return callback.rowCalls.map((call) => ({
    op: call.op,
    form: call.form,
    handle: text(call.handle),
    context: call.context,
    call: text(call.node),
    operand: operandOf(call, text),
  }));
}

describe("callback summary, when the body calls ops on the current entity", () => {
  it.each([...OPERAND_CASES, ...FORM_CASES])(
    "reports each call with its form and operands for $name",
    async ({ source: text, want }) => {
      const located = await project.viewCall(text);

      const summarized = await project.summarize(located);

      expect(describedCalls(located, summarized)).toStrictEqual(
        want.map((call) => ({
          form: "storage",
          handle: "enemies",
          context: "expression-statement",
          ...call,
        })),
      );
    },
  );

  it.each(UNREPORTED_CASES)("reports no call for $name", async ({ source: text }) => {
    const located = await project.viewCall(text);

    const { callback } = await project.summarize(located);

    expect(callback.rowCalls).toStrictEqual([]);
  });

  it.each(RUN_CASES)("records when a call runs $name", async ({ source: text, want }) => {
    const located = await project.viewCall(text);

    const { callback } = await project.summarize(located);

    expect(
      callback.rowCalls.map(({ hazardBefore, repeats, nested }) => ({
        hazardBefore,
        repeats,
        nested,
      })),
    ).toStrictEqual([want]);
  });

  it.each(COUNT_CASES)("counts $name", async ({ source: text, want }) => {
    const located = await project.viewCall(text);

    const { callback } = await project.summarize(located);

    expect(callback.despawnCalls).toBe(want);
  });

  it("records NDEBUG as bound only at the call in scope of a declaration in the body", async () => {
    const located = await project.viewCall(NDEBUG_SOURCE);

    const { callback } = await project.summarize(located);

    expect(callback.rowCalls.map(({ ndebugBound }) => ndebugBound)).toStrictEqual([false, true]);
  });

  it("registers the calls' nodes in source order, whatever order their queries settle in", async () => {
    const located = await project.viewCall(ORDER_SOURCE);

    const { callback } = await project.summarize(located);

    const ids = callback.rowCalls.map(({ node }) => node);
    expect(ids).toHaveLength(3);
    expect(ids).toStrictEqual(ids.toSorted((a, b) => a - b));
  });

  it("adds the declaration files a component's type consulted to the site", async () => {
    const located = await project.viewCall(ORDER_SOURCE);

    const { site } = await project.summarize(located);

    expect(site.declarationFiles).toContain(join(project.root, "app", "components.ts"));
  });
});
