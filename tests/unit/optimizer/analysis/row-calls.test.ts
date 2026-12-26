import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type {
  NamedComponent,
  NodeID,
  RowCall,
  RowField,
} from "../../../../src/plugin/optimizer/facts.js";
import { runtimeCopy, runtimeProject, SPAWN_TIMEOUT_MS } from "../project.js";
import { CallbackProject, type Located, nodeText, type Summarized } from "./callback-project.js";

/** Opens every case source: the ops, a world, and a function. */
const OPS_PRELUDE = `import { despawn, despawnMany, destroyWorld, disable, enable, get, has, hasAny, query, set } from "../../src/ecstatic/index.js";
declare function make(): number;
const world = createWorld();
`;

/** Declares the runtime's namespace as `ecs`, and other values that hold it. */
const NAMESPACE_DECL = `import * as ecs from "../../src/ecstatic/index.js";
declare const apis: Record<number, typeof ecs>;
declare const maybe: typeof ecs | undefined;
let n = 0;
`;

/** The second ecstatic package root of the project, beside the project's own. */
const VENDOR_ROOT = "vendor/ecstatic";

/** Files the cases import: storages bound with `const` and `let`, and a second installed runtime. */
const EXTRA_FILES: Readonly<Record<string, string>> = {
  "app/stores.ts": `import { createWorld, register } from "../src/ecstatic/index.js";
import { Enemy } from "./archetypes.js";

export const shared = register(createWorld(), Enemy);
export let swapped = register(createWorld(), Enemy);
`,
  ...runtimeCopy(runtimeProject(), VENDOR_ROOT),
};

/** A case source whose first loop call is preceded by `declarations`. */
function source(loop: string, declarations = ""): string {
  return `${OPS_PRELUDE}${declarations}${loop}`;
}

/** A case source iterating `storages`, whose view callback holds `body`. */
function loopOver(storages: string, body: string, declarations = ""): string {
  return source(`each(${storages}, (e) => {\n\t${body}\n});`, declarations);
}

/** A case source iterating `enemies`, whose view callback holds `body`. */
function inLoop(body: string, declarations = ""): string {
  return loopOver("enemies", body, declarations);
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

/** The `disable` of the current entity's Shield through `handle`, called as `callee`. */
function disableOf(
  handle: string,
  form: RowCall["form"] = "storage",
  callee = "disable",
): WantCall {
  return {
    op: "disable",
    form,
    handle,
    call: `${callee}(${handle}, e.id, Shield)`,
    operand: { component: { name: "Shield", node: "Shield" } },
  };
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
    source: loopOver(
      "(enemies)",
      "disable(enemies as typeof enemies, ((e.id) as typeof e.id)!, Shield);",
    ),
    want: [
      {
        op: "disable",
        handle: "enemies as typeof enemies",
        call: "disable(enemies as typeof enemies, ((e.id) as typeof e.id)!, Shield)",
        operand: { component: { name: "Shield", node: "Shield" } },
      },
    ],
  },
  {
    name: "a storage imported from a const",
    source: loopOver(
      "shared",
      "disable(shared, e.id, Shield);",
      `import { shared } from "../stores.js";\n`,
    ),
    want: [disableOf("shared")],
  },
  {
    name: "a world, whichever storage the loop iterates",
    source: loopOver(
      "[enemies, marked]",
      "disable(world, e.id, Shield);\n\tdisable(held.world, e.id, Shield);",
      "const held = { world };\n",
    ),
    want: [disableOf("world", "world"), disableOf("held.world", "world")],
  },
  {
    name: "the world a query iterates",
    source: source("query(world, [Position], (e) => {\n\tdisable(world, e.id, Shield);\n});"),
    want: [disableOf("world", "world")],
  },
  {
    name: "an op of the loop's package copy beside one of another copy",
    source: inLoop(
      "vendorDisable(enemies, e.id, Shield);\n\tdisable(enemies, e.id, Shield);",
      `import { disable as vendorDisable } from "../../${VENDOR_ROOT}/src/ecstatic/index.js";\n`,
    ),
    want: [disableOf("enemies")],
  },
  {
    name: "an op of a namespace import, bare, parenthesized, and non-null-asserted",
    source: inLoop(
      "ecs.disable(enemies, e.id, Shield);\n\t(ecs).disable(enemies, e.id, Shield);\n\tecs!.disable(enemies, e.id, Shield);",
      NAMESPACE_DECL,
    ),
    want: ["ecs", "(ecs)", "ecs!"].map((receiver) =>
      disableOf("enemies", "storage", `${receiver}.disable`),
    ),
  },
];

const UNREPORTED_CASES: readonly { name: string; source: string }[] = [
  {
    name: "a call on an id local",
    source: inLoop("const id = e.id;\n\tdisable(enemies, id, Shield);"),
  },
  {
    name: "a call on the id of a nested loop's view of the same name",
    source: inLoop("each(marked, (e) => {\n\t\tdisable(enemies, e.id, Shield);\n\t});"),
  },
  {
    name: "a call on another property of the view",
    source: inLoop("disable(enemies, e.Position as unknown as typeof e.id, Shield);"),
  },
  {
    name: "a storage bound with let",
    source: loopOver("moving", "disable(moving, e.id, Shield);", "let moving = enemies;\n"),
  },
  {
    name: "a storage imported from a let",
    source: loopOver(
      "swapped",
      "disable(swapped, e.id, Shield);",
      `import { swapped } from "../stores.js";\n`,
    ),
  },
  {
    name: "a storage bound as a function parameter",
    source: source(`function run(storage: typeof enemies): void {
	each(storage, (e) => {
		disable(storage, e.id, Shield);
	});
}`),
  },
  {
    name: "a const other than the iterated one",
    source: inLoop("disable(other, e.id, Shield);", "const other = enemies;\n"),
  },
  {
    name: "a storage iterated through an array",
    source: loopOver("[enemies]", "disable(enemies, e.id, Shield);"),
  },
  {
    name: "a handle typed any",
    source: inLoop("disable(anything, e.id, Shield);", "declare const anything: any;\n"),
  },
  {
    name: "a component whose type is a union of components",
    source: inLoop(
      "disable(enemies, e.id, either);",
      "declare const either: typeof Shield | typeof Stunned;\n",
    ),
  },
  {
    name: "a field descriptor held in a variable",
    source: inLoop("get(enemies, e.id, field);", "const field = Position.x;\n"),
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
    name: "hasAny of one component",
    source: inLoop(
      "// @ts-expect-error -- the type rejects a lone component\n\thasAny(world, e.id, Shield);",
    ),
  },
  {
    name: "hasAny of an array with a component the types do not pin",
    source: inLoop(
      "hasAny(world, e.id, [Shield, wide]);",
      "declare const wide: ComponentDescriptor;\n",
    ),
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
      "// @ts-expect-error -- the surplus argument still runs\n\tdisable(enemies, e.id, Shield, make());",
    ),
  },
  {
    name: "a call whose last argument is a spread",
    source: inLoop(
      "set(enemies, e.id, Position.x, ...values);",
      "declare const values: [number];\n",
    ),
  },
  { name: "an optional call", source: inLoop("disable?.(enemies, e.id, Shield);") },
  {
    name: "an op of an element read by a counted index",
    source: inLoop("apis[n++]!.disable(enemies, e.id, Shield);", NAMESPACE_DECL),
  },
  {
    name: "an op of a non-null-asserted variable",
    source: inLoop("maybe!.disable(enemies, e.id, Shield);", NAMESPACE_DECL),
  },
  {
    name: "an op in an optional chain",
    source: inLoop("ecs?.disable(enemies, e.id, Shield);", NAMESPACE_DECL),
  },
];

/** Sources whose first loop callback holds one row call, with whether the call is nested. */
const NESTED_CASES: readonly { name: string; source: string; want: boolean }[] = [
  {
    name: "the body",
    source: inLoop("disable(enemies, e.id, Shield);"),
    want: false,
  },
  {
    name: "a nested function",
    source: inLoop("const later = () => {\n\t\tdisable(enemies, e.id, Shield);\n\t};"),
    want: true,
  },
  {
    name: "an instance field, which runs when the class is constructed",
    source: inLoop("class Probe {\n\t\theld = has(enemies, e.id, Shield);\n\t}"),
    want: true,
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
      `import { despawnMany as vendorMany } from "../../${VENDOR_ROOT}/src/ecstatic/index.js";\n`,
    ),
    want: 1,
  },
  {
    name: "a despawn in a callback that binds no view",
    source: source("each(enemies, () => {\n\tdespawn(world, xs.length as never);\n});"),
    want: 1,
  },
  {
    name: "a despawn through a receiver that is no namespace import",
    source: inLoop("apis[n++]!.despawn(enemies, e.id);", NAMESPACE_DECL),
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
  "set(world, e.id, Shield, { hp: 1 });\n\tenable(enemies, e.id, Shield);",
);

const project = new CallbackProject(
  [],
  [
    ...[...OPERAND_CASES, ...FORM_CASES, ...UNREPORTED_CASES, ...NESTED_CASES, ...COUNT_CASES].map(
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
  const component = ({ name, node }: NamedComponent) => ({ name, node: text(node) });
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
    default:
      return call.argument === "field"
        ? { argument: call.argument, field: field(call.field), value: text(call.value) }
        : {
            argument: call.argument,
            component: component(call.component),
            entries: call.entries.map(({ name, value }) => ({ name, value: text(value) })),
          };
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

  it.each(NESTED_CASES)(
    "records whether a call in $name is nested",
    async ({ source: text, want }) => {
      const located = await project.viewCall(text);

      const { callback } = await project.summarize(located);

      expect(callback.rowCalls.map(({ nested }) => nested)).toStrictEqual([want]);
    },
  );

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
    expect(ids).toHaveLength(2);
    expect(ids).toStrictEqual(ids.toSorted((a, b) => a - b));
  });

  it("adds the declaration files a component's type consulted to the site", async () => {
    const located = await project.viewCall(ORDER_SOURCE);

    const { site } = await project.summarize(located);

    expect(site.declarationFiles).toContain(join(project.root, "app", "components.ts"));
  });
});
