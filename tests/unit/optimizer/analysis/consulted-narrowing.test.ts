import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PackageRoots } from "../../../../src/plugin/optimizer/analysis/roots.js";
import { closeProject, type OpenProject, SPAWN_TIMEOUT_MS } from "../project.js";
import {
  ECS,
  listedAppFiles,
  type ListedCase,
  listedFiles,
  openListedProject,
  RUNTIME,
  siteLister,
} from "./listed-files.js";

/** The files declaring `Config` and the type it extends. */
const CONFIG_FILES = ["app/base.ts", "app/config-type.ts"];

const CONFIG_IMPORT = 'import type { Config } from "./config-type.js";\n';

/** The loop every case holds, which reads a property of `c`. */
const LOOP = "each(s, () => { const read = c.value; });";

/** A value whose property `k` tells a member with a plain `value` from one with an accessor. */
const TAGGED = "declare const c: { k: 1; value: number } | { k: 2; get value(): number };";

const FAIL = "export declare function fail(): never;\n";

const ONE = "export declare const ONE: 1;\n";

/** A main file that adds `imports` and `body`, which can use the storage `s`. */
function mainSource(imports: string, body: string): string {
  return `import { each, type Storage } from "${RUNTIME}";
import { Ship } from "./ecs.js";
${imports}
declare const s: Storage<Ship>;
${body}
`;
}

/** What a case adds to the loop: its imports, the code around the loop, and the files both name. */
interface NarrowingCase {
  readonly name: string;
  readonly imports: string;
  readonly body: string;
  readonly texts: Readonly<Record<string, string>>;
  /** Paths relative to the project root, beside {@link ECS}. */
  readonly lists: readonly string[];
}

/** A case that adds its imports and body to the main file, and lists its files beside {@link ECS}. */
function narrowingCase({ name, imports, body, texts, lists }: NarrowingCase): ListedCase {
  return {
    name,
    source: mainSource(imports, body),
    texts,
    expected: [...lists, ECS].toSorted(),
  };
}

/** A case that runs the loop only where `condition` holds for a `c` of unknown type. */
function guardedCase({
  condition,
  ...rest
}: Omit<NarrowingCase, "body"> & { readonly condition: string }): ListedCase {
  return narrowingCase({
    ...rest,
    body: `declare const c: unknown;\nif (${condition}) { ${LOOP} }`,
  });
}

/**
 * A case whose guard, declared in a dependency, narrows `c` to `type`. A dependency's annotation is not
 * followed, so only the read of the narrowed type itself reaches the files of `type`.
 */
function dependencyGuardCase(
  name: string,
  { type, imports }: Readonly<Record<"type" | "imports", string>>,
  { texts = {}, lists }: Pick<NarrowingCase, "lists"> & Partial<Pick<NarrowingCase, "texts">>,
): ListedCase {
  return guardedCase({
    name,
    imports: 'import { isConfig } from "../node_modules/guards/index.js";',
    condition: "isConfig(c)",
    texts: {
      "node_modules/guards/index.d.ts": `${imports.replaceAll('"./', '"../../app/')}export declare function isConfig(v: unknown): v is ${type};\n`,
      ...texts,
    },
    lists,
  });
}

const CIRCLE = "export interface Circle { value: number }\n";
const SQUARE = "export interface Square { value: number }\n";
const SHAPE_IMPORTS =
  'import type { Circle } from "./circle.js";\nimport type { Square } from "./square.js";\n';
const SHAPE_TEXTS = { "app/circle.ts": CIRCLE, "app/square.ts": SQUARE };
const SHAPE_FILES = ["app/circle.ts", "app/square.ts"];

/** Values narrowed to a type another file declares. */
const NARROWED_TYPE_CASES: readonly ListedCase[] = [
  dependencyGuardCase(
    "an interface that extends another",
    { type: "Config", imports: CONFIG_IMPORT },
    { lists: CONFIG_FILES },
  ),
  dependencyGuardCase(
    "an alias of an object type",
    { type: "Options", imports: 'import type { Options } from "./options.js";\n' },
    {
      texts: { "app/options.ts": "export type Options = { value: number };\n" },
      lists: ["app/options.ts"],
    },
  ),
  dependencyGuardCase(
    "an alias of a union",
    { type: "Shape", imports: 'import type { Shape } from "./shape.js";\n' },
    {
      texts: {
        ...SHAPE_TEXTS,
        "app/shape.ts": `${SHAPE_IMPORTS}export type Shape = Circle | Square;\n`,
      },
      lists: [...SHAPE_FILES, "app/shape.ts"],
    },
  ),
  dependencyGuardCase(
    "a union",
    { type: "Circle | Square", imports: SHAPE_IMPORTS },
    { texts: SHAPE_TEXTS, lists: SHAPE_FILES },
  ),
  dependencyGuardCase(
    "an intersection",
    { type: "Circle & Square", imports: SHAPE_IMPORTS },
    { texts: SHAPE_TEXTS, lists: SHAPE_FILES },
  ),
];

/** A type guard in a file of its own, and a barrel that re-exports it. */
const GUARD_BARREL_TEXTS = {
  "app/barrel.ts": 'export { isConfig } from "./guards.js";\n',
  "app/guards.ts": `${CONFIG_IMPORT}export declare function isConfig(v: unknown): v is Config;\n`,
};

/** A `guards` object typed by an interface that a file of its own declares. */
const INTERFACE_GUARD_TEXTS = {
  "app/guard-types.ts": `${CONFIG_IMPORT}export interface Guards { isConfig: (v: unknown) => v is Config }\n`,
  "app/guards.ts":
    'import type { Guards } from "./guard-types.js";\nexport declare const guards: Guards;\n',
};
const INTERFACE_GUARD_FILES = [...CONFIG_FILES, "app/guard-types.ts", "app/guards.ts"];

/** A loop where a guard holds for `c`, whose `body` compares the tag of `v` with an imported `ONE`. */
function inferredGuardCase(body: string): Pick<ListedCase, "source" | "texts"> {
  return {
    source: mainSource(
      'import { isOne } from "./guards.js";',
      `${TAGGED}\nif (isOne(c)) { ${LOOP} }`,
    ),
    texts: {
      "app/guards.ts": `import { ONE } from "./one.js";
export function isOne(v: { k: 1; value: number } | { k: 2; get value(): number }) {
  ${body}
}
`,
      "app/one.ts": ONE,
    },
  };
}

/** Forms of the function `c` is passed to, each declared in a file of its own. */
const CALLEE_CASES: readonly ListedCase[] = [
  guardedCase({
    name: "a function imported from a barrel",
    imports: 'import { isConfig } from "./barrel.js";',
    condition: "isConfig(c)",
    texts: GUARD_BARREL_TEXTS,
    lists: [...CONFIG_FILES, "app/barrel.ts", "app/guards.ts"],
  }),
  guardedCase({
    name: "a property of a module that star-exports a barrel",
    imports: 'import * as guards from "./outer.js";',
    condition: "guards.isConfig(c)",
    texts: { ...GUARD_BARREL_TEXTS, "app/outer.ts": 'export * from "./barrel.js";\n' },
    lists: [...CONFIG_FILES, "app/barrel.ts", "app/guards.ts", "app/outer.ts"],
  }),
  guardedCase({
    name: "an object literal's arrow function",
    imports: 'import { guards } from "./guards.js";',
    condition: "guards.isConfig(c)",
    texts: {
      "app/guards.ts": `${CONFIG_IMPORT}export const guards = { isConfig: (v: unknown): v is Config => true };\n`,
    },
    lists: [...CONFIG_FILES, "app/guards.ts"],
  }),
  guardedCase({
    name: "an interface's property",
    imports: 'import { guards } from "./guards.js";',
    condition: "guards.isConfig(c)",
    texts: INTERFACE_GUARD_TEXTS,
    lists: INTERFACE_GUARD_FILES,
  }),
  guardedCase({
    name: "a constant a generic call makes",
    imports: 'import { isConfig } from "./guards.js";',
    condition: "isConfig(c)",
    texts: {
      "app/make-guard.ts": "export declare function makeGuard<X>(): (v: unknown) => v is X;\n",
      "app/guards.ts": `${CONFIG_IMPORT}import { makeGuard } from "./make-guard.js";\nexport const isConfig = makeGuard<Config>();\n`,
    },
    lists: [...CONFIG_FILES, "app/guards.ts", "app/make-guard.ts"],
  }),
  guardedCase({
    name: "an element access",
    imports: 'import { guards } from "./guards.js";',
    condition: 'guards["isConfig"](c)',
    texts: INTERFACE_GUARD_TEXTS,
    lists: INTERFACE_GUARD_FILES,
  }),
  guardedCase({
    name: "the result of another call",
    imports: `${CONFIG_IMPORT}import { isA } from "./guards.js";`,
    condition: "isA<Config>()(c)",
    texts: {
      "app/guard-types.ts": "export type Guard<X> = (v: unknown) => v is X;\n",
      "app/guards.ts":
        'import type { Guard } from "./guard-types.js";\nexport declare function isA<X>(): Guard<X>;\n',
    },
    lists: [...CONFIG_FILES, "app/guard-types.ts", "app/guards.ts"],
  }),
  guardedCase({
    name: "either branch of a conditional",
    imports:
      'import { a } from "./left.js";\nimport { b } from "./right.js";\ndeclare const flag: boolean;',
    condition: "(flag ? a : b)(c)",
    texts: {
      "app/left.ts": `${CONFIG_IMPORT}export declare const a: (v: unknown) => v is Config;\n`,
      "app/right.ts": `${CONFIG_IMPORT}export declare const b: (v: unknown) => v is Config;\n`,
    },
    lists: [...CONFIG_FILES, "app/left.ts", "app/right.ts"],
  }),
  narrowingCase({
    name: "a parameter typed by an alias",
    imports: 'import type { Guard } from "./guards.js";',
    body: `declare const c: unknown;
export function run(isConfig: Guard) {
  if (isConfig(c)) { ${LOOP} }
}`,
    texts: {
      "app/guards.ts": `${CONFIG_IMPORT}export type Guard = (v: unknown) => v is Config;\n`,
    },
    lists: [...CONFIG_FILES, "app/guards.ts"],
  }),
];

/** Calls where something beside the function called decides the type of `c`. */
const CALL_PART_CASES: readonly ListedCase[] = [
  guardedCase({
    name: "another argument",
    imports: 'import { is } from "./guards.js";\nimport { token } from "./token.js";',
    condition: "is(c, token)",
    texts: {
      "app/guards.ts": "export declare function is<X>(v: unknown, t: { type: X }): v is X;\n",
      "app/token.ts": `${CONFIG_IMPORT}export declare const token: { type: Config };\n`,
    },
    lists: [...CONFIG_FILES, "app/guards.ts", "app/token.ts"],
  }),
  guardedCase({
    name: "what a function argument returns",
    imports: 'import { is } from "./guards.js";\nimport { token } from "./token.js";',
    condition: "is(c, () => token)",
    texts: {
      "app/guards.ts": "export declare function is<X>(v: unknown, make: () => X): v is X;\n",
      "app/token.ts": `${CONFIG_IMPORT}export declare const token: Config;\n`,
    },
    lists: [...CONFIG_FILES, "app/guards.ts", "app/token.ts"],
  }),
  narrowingCase({
    name: "an argument that picks an overload that does not narrow",
    imports: 'import { check } from "./guards.js";\nimport { token } from "./token.js";',
    body: `declare const c: { value: number } | { get value(): number };
if (check(c, token)) { ${LOOP} }`,
    texts: {
      "app/guards.ts": `export declare function check(v: unknown, t: 1): v is { value: number };
export declare function check(v: unknown, t: 2): boolean;
`,
      "app/token.ts": "export declare const token: 2;\n",
    },
    lists: ["app/guards.ts", "app/token.ts"],
  }),
  guardedCase({
    name: "the object the function is called on",
    imports: 'import { schema } from "./schema.js";',
    condition: "schema.is(c)",
    texts: {
      "app/schema-type.ts": "export interface Schema<X> { is(v: unknown): v is X }\n",
      "app/schema.ts": `${CONFIG_IMPORT}import type { Schema } from "./schema-type.js";\nexport declare const schema: Schema<Config>;\n`,
    },
    lists: [...CONFIG_FILES, "app/schema-type.ts", "app/schema.ts"],
  }),
  guardedCase({
    name: "the class that passes a type argument to the one declaring the function",
    imports: 'import { schema } from "./schema.js";',
    condition: "schema.is(c)",
    texts: {
      "app/schema-type.ts": "export declare class Schema<X> { is(v: unknown): v is X }\n",
      "app/config-schema.ts": `${CONFIG_IMPORT}import { Schema } from "./schema-type.js";\nexport declare class ConfigSchema extends Schema<Config> {}\n`,
      "app/schema.ts":
        'import type { ConfigSchema } from "./config-schema.js";\nexport declare const schema: ConfigSchema;\n',
    },
    lists: [...CONFIG_FILES, "app/config-schema.ts", "app/schema-type.ts", "app/schema.ts"],
  }),
  guardedCase({
    name: "a type argument",
    imports: 'import type { Alias } from "./alias.js";\nimport { is } from "./guards.js";',
    condition: "is<Alias>(c)",
    texts: {
      "app/alias.ts": `${CONFIG_IMPORT}export type Alias = Config;\n`,
      "app/guards.ts": "export declare function is<X>(v: unknown): v is X;\n",
    },
    lists: ["app/alias.ts", ...CONFIG_FILES, "app/guards.ts"],
  }),
  narrowingCase({
    name: "a value pushed to the array the object is read from",
    imports: 'import { made } from "./made.js";',
    body: `const xs = [];\nxs.push(made);\nconst c = xs[0]!;\n${LOOP}`,
    texts: { "app/made.ts": `${CONFIG_IMPORT}export declare const made: Config;\n` },
    lists: [...CONFIG_FILES, "app/made.ts"],
  }),
];

/** Calls that end the flow, so the statements after them see a narrower `c`. */
const FLOW_END_CASES: readonly ListedCase[] = [
  narrowingCase({
    name: "the last statement of a switch case",
    imports: 'import { fail } from "./fail.js";',
    body: `${TAGGED}\nswitch (c.k) { case 2: fail(); }\n${LOOP}`,
    texts: { "app/fail.ts": FAIL },
    lists: ["app/fail.ts"],
  }),
  narrowingCase({
    name: "both branches of a nested if",
    imports:
      'import { fail } from "./fail.js";\nimport { stop } from "./stop.js";\ndeclare const flag: boolean;',
    body: `${TAGGED}\nif (c.k === 2) { if (flag) fail(); else stop(); }\n${LOOP}`,
    texts: { "app/fail.ts": FAIL, "app/stop.ts": "export declare function stop(): never;\n" },
    lists: ["app/fail.ts", "app/stop.ts"],
  }),
  narrowingCase({
    name: "the statement after a condition held in a variable",
    imports: 'import { fail } from "./fail.js";',
    body: `${TAGGED}\nconst bad = c.k === 2;\nif (bad) fail();\n${LOOP}`,
    texts: { "app/fail.ts": FAIL },
    lists: ["app/fail.ts"],
  }),
];

/** Comparisons of a copy of `c.k`. */
const COPY_CASES: readonly ListedCase[] = [
  narrowingCase({
    name: "a variable",
    imports: 'import { ONE } from "./one.js";',
    body: `${TAGGED}\nconst kind = c.k;\nif (kind === ONE) { ${LOOP} }`,
    texts: { "app/one.ts": ONE },
    lists: ["app/one.ts"],
  }),
  narrowingCase({
    name: "a destructured variable",
    imports: 'import { ONE } from "./one.js";',
    body: `${TAGGED}\nconst { k } = c;\nif (k === ONE) { ${LOOP} }`,
    texts: { "app/one.ts": ONE },
    lists: ["app/one.ts"],
  }),
];

let project: OpenProject;

beforeAll(async () => {
  project = await openListedProject();
}, SPAWN_TIMEOUT_MS);

afterAll(() => closeProject(project.session));

describe("the declaration files of a site whose callback reads a narrowed object", () => {
  it.each(NARROWED_TYPE_CASES)(
    "list the files declaring the narrowed type for $name",
    async (testCase) => {
      const files = await listedAppFiles(project, testCase);

      expect(files).toStrictEqual(testCase.expected);
    },
  );

  it("leave out the runtime file declaring a type the narrowed type extends", async () => {
    const testCase = dependencyGuardCase(
      "a runtime type",
      { type: "Filtered", imports: 'import type { Filtered } from "./filtered.js";\n' },
      {
        texts: {
          "app/filtered.ts": `import type { EachFilter } from "${RUNTIME}";\nexport interface Filtered extends EachFilter { value: number }\n`,
        },
        lists: ["app/filtered.ts"],
      },
    );

    const [files] = await listedFiles(project, testCase);

    expect(files).toStrictEqual([
      ECS,
      "app/filtered.ts",
      "node_modules/guards/index.d.ts",
      "src/ecstatic/archetype.ts",
      "src/ecstatic/component.ts",
      "src/ecstatic/world.ts",
    ]);
  });

  it.each(CALLEE_CASES)(
    "list the file declaring the function the object is passed to for $name",
    async (testCase) => {
      const files = await listedAppFiles(project, testCase);

      expect(files).toStrictEqual(testCase.expected);
    },
  );

  it("list what the only return of a longer guard body reads", async () => {
    const testCase = inferredGuardCase(
      "const always = (): boolean => { return true; };\n  try {\n    return v.k === ONE;\n  } finally {\n    console.log(always());\n  }",
    );

    const files = await listedAppFiles(project, testCase);

    expect(files).toStrictEqual([ECS, "app/guards.ts", "app/one.ts"]);
  });

  it("leave out what a guard body with several returns reads", async () => {
    const testCase = inferredGuardCase("if (v.k !== ONE) return false;\n  return true;");

    const files = await listedAppFiles(project, testCase);

    expect(files).toStrictEqual([ECS, "app/guards.ts"]);
  });

  it.each(CALL_PART_CASES)(
    "list the files deciding the type of $name in a call that names the object",
    async (testCase) => {
      const files = await listedAppFiles(project, testCase);

      expect(files).toStrictEqual(testCase.expected);
    },
  );

  it("leave out what a call into the runtime takes beside the object", async () => {
    const source = `import { despawn, each, type Storage } from "${RUNTIME}";
import { Ship } from "./ecs.js";
import { id } from "./made.js";
declare const s: Storage<Ship>;
despawn(s, id);
each(s, () => { const read = s.count; });
`;
    const texts = {
      "app/made.ts": `import type { EntityId } from "${RUNTIME}";\nexport declare const id: EntityId<any>;\n`,
    };

    const files = await listedAppFiles(project, { source, texts });

    expect(files).toStrictEqual([ECS]);
  });

  it.each(FLOW_END_CASES)(
    "list the file declaring a function called as $name",
    async (testCase) => {
      const files = await listedAppFiles(project, testCase);

      expect(files).toStrictEqual(testCase.expected);
    },
  );

  it.each(COPY_CASES)(
    "list the file declaring what a copy of its property held in $name is compared with",
    async (testCase) => {
      const files = await listedAppFiles(project, testCase);

      expect(files).toStrictEqual(testCase.expected);
    },
  );
});

describe("the declaration files of a site analyzed after another read", () => {
  it("list every file of a type an earlier site reached through a cycle", async () => {
    const source = mainSource(
      'import { forest, tree } from "./woods.js";',
      `each(s, () => { const read = tree.value; });
each(s, () => { const read = forest.value; });`,
    );
    const texts = {
      "app/tree.ts":
        'import type { Forest } from "./forest.js";\nexport interface Tree { forest: Forest; value: number }\n',
      "app/forest.ts":
        'import type { Tree } from "./tree.js";\nexport interface Forest { tree: Tree; value: number }\n',
      "app/woods.ts": `import type { Forest } from "./forest.js";
import type { Tree } from "./tree.js";
export declare const forest: Forest;
export declare const tree: Tree;
`,
    };

    const [, files = []] = await listedFiles(project, { source, texts });

    expect(files.filter((rel) => rel.startsWith("app/"))).toStrictEqual([
      ECS,
      "app/forest.ts",
      "app/tree.ts",
      "app/woods.ts",
    ]);
  });

  it("list the same files when the file is analyzed again", async () => {
    const source = mainSource(
      `import { VERSION } from "${RUNTIME}";\nimport { made } from "./made.js";`,
      "each(s, () => { const read = [made.value, VERSION.length]; });",
    );
    const texts = { "app/made.ts": `${CONFIG_IMPORT}export declare const made: Config;\n` };
    const list = await siteLister(project, { source, texts });
    const first = await list();

    const second = await list();

    expect(first.flat()).toStrictEqual(
      expect.arrayContaining(["app/made.ts", "src/ecstatic/version.ts"]),
    );
    expect(second).toStrictEqual(first);
  });

  it("list the file a module exports from after an edit to that module alone", async () => {
    const source = mainSource(
      'import { settings } from "./settings.js";',
      "each(s, () => { const read = settings.value; });",
    );
    const texts = {
      ...SHAPE_TEXTS,
      "app/settings.ts":
        'import type { Circle } from "./circle.js";\nexport declare const settings: Circle;\n',
    };
    const edited = {
      "app/settings.ts":
        'import type { Square } from "./square.js";\nexport declare const settings: Square;\n',
    };
    const roots = new PackageRoots();
    await listedAppFiles(project, { source, texts }, roots);

    const files = await listedAppFiles(project, { source, texts: edited }, roots);

    expect(files).toStrictEqual([ECS, "app/settings.ts", "app/square.ts"]);
  });
});
