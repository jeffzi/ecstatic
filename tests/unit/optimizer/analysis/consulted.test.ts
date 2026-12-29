import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { closeProject, type OpenProject, SPAWN_TIMEOUT_MS } from "../project.js";
import {
  ECS,
  listedAppFiles,
  type ListedCase,
  openListedProject,
  RUNTIME,
} from "./listed-files.js";

/** The app module that re-exports what a case imports. */
const BARREL = "app/barrel.ts";

const RUNTIME_BARREL = `export * from "${RUNTIME}";\n`;

const STORES_BARREL = 'export { enemies } from "./stores.js";\n';

/** The files declaring the type of the imported `config`. */
const CONFIG_FILES = ["app/base.ts", "app/config-type.ts", "app/config.ts"];

/** A main file that iterates a storage of no resolvable shape through `callee`, which `imports` names. */
function calleeSource(imports: string, callee: string): string {
  return `${imports}
declare const s: any;
${callee}(s, () => {});
`;
}

/** Calls whose callee reaches the runtime through the app's own modules. */
const CALLEE_CASES: readonly ListedCase[] = [
  {
    name: "a named re-export",
    source: calleeSource('import { each } from "./barrel.js";', "each"),
    texts: { [BARREL]: `export { each } from "${RUNTIME}";\n` },
    expected: [BARREL],
  },
  {
    name: "a renamed re-export",
    source: calleeSource('import { forEach as visit } from "./barrel.js";', "visit"),
    texts: { [BARREL]: `export { each as forEach } from "${RUNTIME}";\n` },
    expected: [BARREL],
  },
  {
    name: "a star re-export",
    source: calleeSource('import { each } from "./barrel.js";', "each"),
    texts: { [BARREL]: RUNTIME_BARREL },
    expected: [BARREL],
  },
  {
    name: "a namespace re-export",
    source: calleeSource('import { ecs } from "./barrel.js";', "ecs.each"),
    texts: { [BARREL]: `export * as ecs from "${RUNTIME}";\n` },
    expected: [BARREL],
  },
  {
    name: "a namespace import of a star re-export",
    source: calleeSource('import * as ecs from "./barrel.js";', "ecs.each"),
    texts: { [BARREL]: RUNTIME_BARREL },
    expected: [BARREL],
  },
  {
    name: "an import the module exports again",
    source: calleeSource('import { each } from "./barrel.js";', "each"),
    texts: { [BARREL]: `import { each } from "${RUNTIME}";\nexport { each };\n` },
    expected: [BARREL],
  },
  {
    name: "a chain of named and star re-exports",
    source: calleeSource('import { visit } from "./outer.js";', "visit"),
    texts: {
      "app/outer.ts": 'export * from "./middle.js";\n',
      "app/middle.ts": 'export { forEach as visit } from "./inner.js";\n',
      "app/inner.ts": 'export * from "./last.js";\n',
      "app/last.ts": `export { each as forEach } from "${RUNTIME}";\n`,
    },
    expected: ["app/inner.ts", "app/last.ts", "app/middle.ts", "app/outer.ts"],
  },
  {
    name: "a star re-export of a namespace re-export",
    source: calleeSource('import * as app from "./outer.js";', "app.ecs.each"),
    texts: {
      "app/outer.ts": 'export * from "./inner.js";\n',
      "app/inner.ts": `export * as ecs from "${RUNTIME}";\n`,
    },
    expected: ["app/inner.ts", "app/outer.ts"],
  },
  {
    name: "a local name for a member of a namespace import",
    source: calleeSource('import * as ecs from "./barrel.js";\nimport visit = ecs.each;', "visit"),
    texts: { [BARREL]: `export { each } from "${RUNTIME}";\n` },
    expected: [BARREL],
  },
  {
    name: "a value typed as the module",
    source: calleeSource('declare const ecs: typeof import("./barrel.js");', "ecs.each"),
    texts: { [BARREL]: 'export * from "./inner.js";\n', "app/inner.ts": RUNTIME_BARREL },
    expected: [BARREL, "app/inner.ts"],
  },
];

/** A main file iterating `Storage<Ship>` with a callback holding `body`, once `imports` are added. */
function shipLoop(imports: string, body: string): string {
  return `import { createWorld, disable, each, has, resource, set, setResource, spawn, type Storage } from "${RUNTIME}";
import { Position, Ship, Stunned } from "./ecs.js";
${imports}
declare const s: Storage<Ship>;
const world = createWorld();
const Score = resource("Score", { nested: { deep: { n: 0 } } });
const visited: number[] = [];
const plain = { size: 1 };
let total = 0;
each(s, (e) => {
  ${body}
});
`;
}

/** Calls naming a component, storage, or archetype that app modules re-export. */
const OPERAND_CASES: readonly ListedCase[] = [
  {
    name: "an archetype the storage's type names",
    source: `import { each, type Storage } from "${RUNTIME}";
import { Ship } from "./barrel.js";
declare const s: Storage<Ship>;
each(s, () => {});
`,
    texts: { [BARREL]: 'export * from "./ecs.js";\n' },
    expected: [BARREL, ECS],
  },
  {
    name: "an archetype the call that makes the storage names",
    source: `import { createWorld, each, register } from "${RUNTIME}";
import { Foe } from "./barrel.js";
each(register(createWorld(), Foe), () => {});
`,
    texts: { [BARREL]: 'export { Enemy as Foe } from "./ecs.js";\n' },
    expected: [BARREL, ECS],
  },
  {
    name: "a storage",
    source: `import { each } from "${RUNTIME}";
import { enemies } from "./barrel.js";
each(enemies, () => {});
`,
    texts: { [BARREL]: STORES_BARREL },
    expected: [BARREL, ECS, "app/stores.ts"],
  },
  {
    name: "a component the archetype's own module names",
    source: `import { each, type Storage } from "${RUNTIME}";
import { Fleet } from "./fleet.js";
declare const s: Storage<typeof Fleet>;
each(s, () => {});
`,
    texts: {
      [BARREL]: 'export { Position } from "./ecs.js";\n',
      "app/fleet.ts": `import { archetype } from "${RUNTIME}";
import { Position } from "./barrel.js";
export const Fleet = archetype([Position]);
`,
    },
    expected: [BARREL, ECS, "app/fleet.ts"],
  },
  {
    name: "a component the filter names",
    source: `import { each, type Storage } from "${RUNTIME}";
import { Position } from "./barrel.js";
import { Ship } from "./ecs.js";
declare const s: Storage<Ship>;
each(s, [Position], () => {});
`,
    texts: { [BARREL]: 'export { Position } from "./ecs.js";\n' },
    expected: [BARREL, ECS],
  },
  {
    name: "a component the filter reads off a namespace",
    source: `import { each, type Storage } from "${RUNTIME}";
import * as parts from "./barrel.js";
import { Ship } from "./ecs.js";
declare const s: Storage<Ship>;
each(s, [parts.Position], () => {});
`,
    texts: { [BARREL]: 'export * from "./ecs.js";\n' },
    expected: [BARREL, ECS],
  },
  {
    name: "a component an op in the callback names",
    source: shipLoop('import { Stunned as Dazed } from "./barrel.js";', "disable(s, e.id, Dazed);"),
    texts: { [BARREL]: 'export { Stunned } from "./ecs.js";\n' },
    expected: [BARREL, ECS],
  },
  {
    name: "the iterated storage an op in the callback names by another import",
    source: `import { each, set } from "${RUNTIME}";
import { enemies as others } from "./barrel.js";
import { Position } from "./ecs.js";
import { enemies } from "./stores.js";
each(enemies, (e) => {
  set(others, e.id, Position.x, 1);
});
`,
    texts: { [BARREL]: STORES_BARREL },
    expected: [BARREL, ECS, "app/stores.ts"],
  },
  {
    name: "a storage a spawn in the callback names",
    source: shipLoop('import { enemies } from "./barrel.js";', "spawn(enemies);"),
    texts: { [BARREL]: STORES_BARREL },
    expected: [BARREL, ECS, "app/stores.ts"],
  },
];

/** Calls naming a component that has no field, so no field's type points at its file. */
const TAG_CASES: readonly ListedCase[] = [
  {
    name: "a filter names",
    source: `import { each, type Storage } from "${RUNTIME}";
import { Ship } from "./ecs.js";
import { Cold } from "./tag-alias.js";
declare const s: Storage<Ship>;
each(s, [Cold], () => {});
`,
    expected: [ECS, "app/tag-alias.ts", "app/tags.ts"],
  },
  {
    name: "an op in the callback names",
    source: shipLoop('import { Cold } from "./tag-alias.js";', "if (has(s, e.id, Cold)) return;"),
    expected: [ECS, "app/tag-alias.ts", "app/tags.ts"],
  },
];

/** A case whose callback holds `body`, which reads the type of the imported `config`. */
function configCase(name: string, body: string): ListedCase {
  return {
    name,
    source: shipLoop('import { config } from "./config.js";', body),
    expected: [...CONFIG_FILES, ECS],
  };
}

/** A case whose callback holds `body`, which reads the type of `value`, imported from `values.ts`. */
function valueCase(name: string, value: string, body: string): ListedCase {
  return {
    name,
    source: shipLoop(`import { ${value} } from "./values.js";`, body),
    expected: [ECS, "app/values.ts"],
  };
}

/** A case that iterates only where `guard`, a call of a type guard from `guards.ts`, holds. */
function guardCase(
  name: string,
  { declared, guard, read }: Readonly<Record<"declared" | "guard" | "read", string>>,
  typeFiles: readonly string[] = ["app/base.ts", "app/config-type.ts"],
): ListedCase {
  return {
    name,
    source: `import { each, type Storage } from "${RUNTIME}";
import { Ship } from "./ecs.js";
import { isConfig, isOne } from "./guards.js";
declare const s: Storage<Ship>;
${declared}
if (${guard}) {
  each(s, () => {
    const read = ${read};
  });
}
`,
    texts: {
      "app/guards.ts": `import type { Config } from "./config-type.js";
export declare function isConfig(value: unknown): value is Config;
export declare function isOne(value: number): value is 1;
`,
    },
    expected: [...typeFiles, ECS, "app/guards.ts"],
  };
}

/** Callbacks whose accesses have types that decide whether they can run user code. */
const HAZARD_CASES: readonly ListedCase[] = [
  configCase("a property read", "const read = config.value;"),
  configCase("a property write", "config.value = 1;"),
  configCase("an element read by a string key", 'const read = config["value"];'),
  configCase("a destructured property", "const { value } = config;"),
  configCase("a property destructured by a nested pattern", "const { nested: { deep } } = config;"),
  configCase("two reads of one object", "const sum = config.value + config.value;"),
  {
    name: "a property of a re-exported object",
    source: shipLoop('import { settings } from "./barrel.js";', "const read = settings.value;"),
    texts: { [BARREL]: 'export { config as settings } from "./config.js";\n' },
    expected: [BARREL, ...CONFIG_FILES, ECS].toSorted(),
  },
  {
    name: "a property of an object typed by the call that makes it",
    source: shipLoop('import { made } from "./made.js";', "const read = made.value;"),
    texts: {
      "app/factory.ts": `import { config } from "./config.js";
export function makeConfig() {
  return config;
}
`,
      "app/made.ts": `import { makeConfig } from "./factory.js";
export const made = makeConfig();
`,
    },
    expected: [...CONFIG_FILES, ECS, "app/factory.ts", "app/made.ts"],
  },
  {
    name: "a property of a variable typed by a later assignment",
    source: shipLoop(
      'import { config } from "./config.js";',
      "let current;\n  current = config;\n  const read = current.value;",
    ),
    expected: [...CONFIG_FILES, ECS],
  },
  {
    name: "a property of a variable typed by the array a loop assigns it from",
    source: shipLoop(
      'import { config } from "./config.js";',
      "let current;\n  for (current of [config]) {\n    const read = current.value;\n  }",
    ),
    expected: [...CONFIG_FILES, ECS],
  },
  guardCase("a property of a value a type guard outside the loop narrows", {
    declared: "declare const candidate: unknown;",
    guard: "isConfig(candidate)",
    read: "candidate.value",
  }),
  guardCase("a property of an element a type guard outside the loop narrows", {
    declared: "declare const items: unknown[];",
    guard: "isConfig(items[0])",
    read: "items[0].value",
  }),
  {
    name: "a property of a mapped type an import type names through a chain of star re-exports",
    source: shipLoop(
      'declare const settings: Readonly<import("./barrel.js").Config>;',
      "const read = settings.value;",
    ),
    texts: {
      [BARREL]: 'export * from "./middle.js";\nexport * from "./values.js";\n',
      "app/middle.ts": 'export * from "./config-type.js";\n',
    },
    expected: [BARREL, "app/base.ts", "app/config-type.ts", ECS, "app/middle.ts"],
  },
  guardCase(
    "a property of a value whose sibling binding a type guard narrows",
    {
      declared: `declare function load(): { tag: 1; payload: { value: number } } | { tag: 2; payload: string };
const { tag, payload } = load();`,
      guard: "isOne(tag)",
      read: "payload.value",
    },
    [],
  ),
  {
    name: "a property of a value an inferred type predicate narrows",
    source: `import { each, type Storage } from "${RUNTIME}";
import { Ship } from "./ecs.js";
import { isShape } from "./guards.js";
declare const s: Storage<Ship>;
declare const shape: { value: number } | string;
if (isShape(shape)) {
  each(s, () => {
    const read = shape.value;
  });
}
`,
    texts: {
      "app/guards.ts": `import { nothing } from "./values.js";
export function isShape(value: { value: number } | string) {
  return typeof value !== "string" && value !== nothing;
}
`,
    },
    expected: [ECS, "app/guards.ts", "app/values.ts"],
  },
  {
    name: "a property of a value a call that never returns narrows",
    source: `import { each, type Storage } from "${RUNTIME}";
import { Ship } from "./ecs.js";
import { fail } from "./fail.js";
declare const s: Storage<Ship>;
declare const shape: { value: number } | string;
if (typeof shape === "string") {
  console.log("no shape");
  fail();
}
each(s, () => {
  const read = shape.value;
});
`,
    texts: { "app/fail.ts": "export declare function fail(): never;\n" },
    expected: [ECS, "app/fail.ts"],
  },
  {
    name: "a property of a value a switch narrows",
    source: `import { each, type Storage } from "${RUNTIME}";
import { Ship } from "./ecs.js";
import { amount } from "./values.js";
declare const s: Storage<Ship>;
declare const shape: { tag: 1; value: number } | { tag: 2; value: string };
switch (shape.tag) {
  case amount:
    each(s, () => {
      const read = shape.value;
    });
}
`,
    expected: [ECS, "app/values.ts"],
  },
  {
    name: "a property of an object destructured from a dynamic import",
    source: shipLoop(
      'const { config } = await import("./config.js");',
      "const read = config.value;",
    ),
    expected: [...CONFIG_FILES, ECS],
  },
  {
    name: "a property of an object destructured from a namespace import",
    source: shipLoop(
      'import * as app from "./barrel.js";\nconst { config } = app;',
      "const read = config.value;",
    ),
    texts: { [BARREL]: 'export * from "./config.js";\n' },
    expected: [BARREL, ...CONFIG_FILES, ECS].toSorted(),
  },
  configCase("an element read by a computed key", "const read = config[String(e.id)];"),
  valueCase("a unary operand", "amount", "const negated = -amount;"),
  valueCase("a left operand", "amount", "const product = amount * 2;"),
  valueCase("a right operand", "amount", "const product = 2 * amount;"),
  valueCase(
    "an operand behind an assertion",
    "boxed",
    "const negated = -(boxed as unknown as number);",
  ),
  valueCase("a nullish left operand", "nothing", "if (nothing == plain) return;"),
  valueCase("a nullish right operand", "nothing", "if (plain == nothing) return;"),
  valueCase("a template literal's value", "amount", "const label = `${amount}`;"),
  valueCase("a computed key", "amount", "const keyed = { [amount]: 1 };"),
  valueCase("an argument of a Math method", "amount", "const size = Math.abs(amount);"),
  valueCase("an argument an op reads", "spot", "set(s, e.id, Position, spot);"),
  valueCase(
    "an object nested in an argument an op reads",
    "inner",
    "setResource(world, Score, { nested: inner });",
  ),
];

/** Calls that name an object, or read a type, no listed file declares. */
const UNLISTED_CASES: readonly ListedCase[] = [
  {
    name: "what the body of a function an object is passed to reads",
    source: `import { each, type Storage } from "${RUNTIME}";
import { Ship } from "./ecs.js";
import { show } from "./show.js";
declare const s: Storage<Ship>;
declare const local: { value: number };
show(local);
each(s, () => {
  const read = local.value;
});
`,
    texts: {
      "app/show.ts": `import { amount } from "./values.js";
export function show(value: object) {
  const shown = amount;
  console.log(value, shown);
}
`,
    },
    expected: [ECS, "app/show.ts"],
  },
  {
    name: "the call's own file, which declares the iterated component",
    source: `import { archetype, component, each, type Storage } from "${RUNTIME}";
const Local = component("Local", { n: 0 });
const Marker = archetype([Local]);
declare const s: Storage<typeof Marker>;
each(s, () => {});
`,
    expected: [],
  },
  {
    name: "an imported object whose type nothing reads",
    source: shipLoop(
      'import { config } from "./config.js";',
      "total += e.Position.x;\n  if (config === undefined) return;",
    ),
    expected: [ECS],
  },
  {
    name: "an imported object beside a field destructured from the view",
    source: `import { each, type Storage } from "${RUNTIME}";
import { config } from "./config.js";
import { Ship } from "./ecs.js";
declare const s: Storage<Ship>;
let total = 0;
each(s, ({ Position: { x } }) => {
  total += x;
  if (config === undefined) return;
});
`,
    expected: [ECS],
  },
  {
    name: "the call's own file, which declares the type read",
    source: shipLoop(
      "interface Local { value: number }\ndeclare const local: Local;",
      "const read = local.value;",
    ),
    expected: [ECS],
  },
];

/** A main file iterating a storage typed by `type`, which `imports` name and no module exports. */
function lackingSource(imports: string, type: string): string {
  return `import { each, type Storage } from "${RUNTIME}";
${imports}
declare const s: Storage<${type}>;
each(s, () => {});
`;
}

/** Calls naming an export that no module declares yet, which an edit of a listed file can add. */
const LACKING_CASES: readonly ListedCase[] = [
  {
    name: "an import",
    source: lackingSource('import type { Boat } from "./ecs.js";', "Boat"),
    expected: [ECS],
  },
  {
    name: "an import through named and star re-exports",
    source: lackingSource('import type { Boat } from "./barrel.js";', "Boat"),
    texts: {
      [BARREL]: 'export type { Ferry as Boat } from "./inner.js";\n',
      "app/inner.ts": 'export * from "./ferries.js";\n',
      // Exports the name imported, not the one the barrel asks for.
      "app/ferries.ts": "export type Boat = unknown;\n",
    },
    expected: [BARREL, "app/ferries.ts", "app/inner.ts"],
  },
  {
    name: "a name read off a namespace import of a star re-export",
    source: lackingSource('import type * as app from "./barrel.js";', "app.Boat"),
    texts: { [BARREL]: 'export * from "./ecs.js";\n' },
    expected: [BARREL, ECS],
  },
];

let project: OpenProject;

beforeAll(async () => {
  project = await openListedProject();
}, SPAWN_TIMEOUT_MS);

afterAll(() => closeProject(project.session));

describe("a site's declaration files", () => {
  it.each(CALLEE_CASES)(
    "list every app module between the callee and the runtime for $name",
    async (testCase) => {
      const files = await listedAppFiles(project, testCase);

      expect(files).toStrictEqual(testCase.expected);
    },
  );

  it("list the app module that re-exports an op called two iterations deep", async () => {
    const source = shipLoop(
      `import { disable as op } from "./barrel.js";
import { Enemy } from "./ecs.js";
declare const others: Storage<typeof Enemy>;`,
      "each(others, (o) => { op(others, o.id, Stunned); });",
    );
    const texts = { [BARREL]: RUNTIME_BARREL };

    const files = await listedAppFiles(project, { source, texts });

    expect(files).toStrictEqual([BARREL, ECS]);
  });

  it.each(OPERAND_CASES)(
    "list every app module between the call and the declaration of $name",
    async (testCase) => {
      const files = await listedAppFiles(project, testCase);

      expect(files).toStrictEqual(testCase.expected);
    },
  );

  it.each(LACKING_CASES)(
    "list every app module that can come to export $name",
    async (testCase) => {
      const files = await listedAppFiles(project, testCase);

      expect(files).toStrictEqual(testCase.expected);
    },
  );

  it.each(TAG_CASES)("list the files declaring a tag $name", async (testCase) => {
    const files = await listedAppFiles(project, testCase);

    expect(files).toStrictEqual(testCase.expected);
  });

  it.each(HAZARD_CASES)(
    "list the files declaring the type a hazard decision reads for $name",
    async (testCase) => {
      const files = await listedAppFiles(project, testCase);

      expect(files).toStrictEqual(testCase.expected);
    },
  );

  it.each(UNLISTED_CASES)("leave out $name", async (testCase) => {
    const files = await listedAppFiles(project, testCase);

    expect(files).toStrictEqual(testCase.expected);
  });
});
