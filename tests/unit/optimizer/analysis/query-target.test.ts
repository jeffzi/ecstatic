import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { analyze } from "../../../../src/plugin/optimizer/analysis/analyze.js";
import { PackageRoots } from "../../../../src/plugin/optimizer/analysis/roots.js";
import { sourceFileName } from "../../../../src/plugin/optimizer/compiler.js";
import type {
  Component,
  FieldKind,
  QueryComponent,
  QueryTarget,
  Site,
} from "../../../../src/plugin/optimizer/facts.js";
import type { NodeTable } from "../../../../src/plugin/optimizer/nodes.js";
import type { ProjectView, Session } from "../../../../src/plugin/optimizer/session.js";
import { locate } from "../locate.js";
import {
  caseFile,
  caseFiles,
  closeProject,
  openProject,
  projectPath,
  relativePath,
  runtimeProject,
  SHARED_ARCHETYPE_FILES,
  SPAWN_TIMEOUT_MS,
} from "../project.js";

/** Opens every case file: the runtime API, the shared components, and a world. */
const CASE_PRELUDE = `import { component, createWorld, query, spawn, type Storage } from "../../src/ecstatic/index.js";
import type { ComponentDescriptor } from "../../src/ecstatic/component.js";
import { Ship } from "../archetypes.js";
import { Speed } from "../barrel.js";
import * as barrel from "../barrel.js";
import { Boost, ChildOf, Shield, Stunned, Velocity } from "../components.js";
import * as parts from "../components.js";
import { Glow } from "../made.js";
import { Position } from "../position.js";
import { Current } from "../swapped.js";
import * as swapped from "../swapped.js";
declare const world: ReturnType<typeof createWorld>;
declare function visit(value: unknown): void;
`;

/** The app modules the cases import beside the shared ones. */
const MODULES: Readonly<Record<string, string>> = {
  "app/barrel.ts": 'export { Velocity as Speed } from "./components.js";\n',
  "app/made.ts": `import { components } from "../src/ecstatic/index.js";

export const { Glow } = components({ Glow: { power: 0 } });
`,
  "app/swapped.ts": `import { Position } from "./position.js";

export let Current = Position;
export function swap(next: typeof Position): void {
  Current = next;
}
`,
};

/** A `query` over `target`, after the declarations it needs. */
interface TargetCase {
  readonly name: string;
  readonly declarations?: string;
  readonly target: string;
  /** The whole case text, when the call cannot stand at the end of the file. */
  readonly source?: string;
}

interface ResolvedCase extends TargetCase {
  readonly want: readonly QueryComponent[];
}

interface FormCase extends TargetCase {
  readonly form: QueryTarget["form"];
}

/** A component with one field per entry of `fields`. */
function data(name: string, fields: Readonly<Record<string, FieldKind>>): Component {
  return {
    name,
    fields: Object.entries(fields).map(([field, kind]) => ({ name: field, kind })),
    relation: false,
  };
}

const POSITION = data("Position", { x: "number", y: "number" });

const SHIELD = data("Shield", { hp: "number", active: "boolean", label: "plain", owner: "plain" });

const STUNNED = data("Stunned", {});

const CHILD_OF: Component = {
  ...data("ChildOf", { order: "number", pinned: "boolean" }),
  relation: true,
};

/** `component` as the `all` axis names it. */
function inAll(component: Component): QueryComponent {
  return { ...component, axis: "all" };
}

/** `component` as the `any` axis names it. */
function inAny(component: Component): QueryComponent {
  return { ...component, axis: "any" };
}

const RESOLVED_CASES: readonly ResolvedCase[] = [
  {
    name: "an array literal as the all axis",
    target: "[Position, ChildOf]",
    want: [inAll(POSITION), inAll(CHILD_OF)],
  },
  {
    name: "an object literal's all and any axes, all first, without its none axis",
    target: "{ none: [Boost], any: [Shield, Stunned], all: [Position] }",
    want: [inAll(POSITION), inAny(SHIELD), inAny(STUNNED)],
  },
  {
    name: "a binding typed as a component tuple",
    declarations: "declare const wanted: readonly [typeof Position, typeof Stunned];\n",
    target: "wanted",
    want: [inAll(POSITION), inAll(STUNNED)],
  },
  {
    name: "a binding whose type leaves the any axis out",
    declarations:
      "declare const wanted: { readonly all: readonly [typeof Position]; readonly any?: readonly [typeof Stunned] };\n",
    target: "wanted",
    want: [inAll(POSITION), inAny(STUNNED)],
  },
  {
    name: "a type parameter constrained to a component tuple",
    target: "wanted",
    source:
      "function run<T extends readonly [typeof Position]>(wanted: T): void {\n  query(world, wanted, () => {});\n}\n",
    want: [inAll(POSITION)],
  },
  {
    name: "a target whose none axis has no fixed components",
    declarations: "declare const banned: readonly ComponentDescriptor[];\n",
    target: "{ all: [Position], none: banned }",
    want: [inAll(POSITION)],
  },
  {
    name: "a component both axes name once, as an all component",
    target: "{ all: [Position], any: [Position, Stunned] }",
    want: [inAll(POSITION), inAny(STUNNED)],
  },
  {
    name: "an all component named after an Object.prototype member",
    declarations: 'const Text = component("toString");\n',
    target: "[Text]",
    want: [inAll(data("toString", {}))],
  },
];

const UNRESOLVED_CASES: readonly TargetCase[] = [
  { name: "is any", declarations: "declare const wanted: any;\n", target: "wanted" },
  {
    name: "is a union of target types",
    declarations:
      "declare const wanted: { readonly all: readonly [typeof Position]; readonly any: readonly [typeof Stunned] } | { readonly all: readonly [typeof Position] };\n",
    target: "wanted",
  },
  {
    name: "is an array of no fixed length",
    declarations: "declare const wanted: readonly (typeof Position)[];\n",
    target: "wanted",
  },
  {
    name: "has a rest element in its all axis",
    declarations: "declare const wanted: readonly [typeof Position, ...(typeof Velocity)[]];\n",
    target: "wanted",
  },
  {
    name: "has an optional element in its any axis",
    declarations:
      "declare const wanted: { readonly all: readonly [typeof Position]; readonly any: readonly [(typeof Shield)?] };\n",
    target: "wanted",
  },
  {
    name: "has a variadic element in its all axis",
    target: "wanted",
    source:
      "function run<T extends readonly ComponentDescriptor[]>(wanted: readonly [typeof Position, ...T]): void {\n  query(world, wanted, () => {});\n}\n",
  },
  {
    name: "has an element that is a union of components",
    declarations: "declare const either: typeof Position | typeof Velocity;\n",
    target: "{ all: [Position], any: [either] }",
  },
  {
    name: "has an element that is a union of components sharing a name",
    declarations:
      'const Other = component("Position", { z: 0 });\ndeclare const either: typeof Position | typeof Other;\n',
    target: "{ all: [either] }",
  },
  {
    name: "names two different components alike across its axes",
    declarations: 'const Other = component("Position", { z: 0 });\n',
    target: "{ all: [Position], any: [Other] }",
  },
  {
    name: "has an any component named after an Object.prototype member",
    declarations: 'const Text = component("toString");\n',
    target: "{ all: [Position], any: [Text] }",
  },
];

const FORM_CASES: readonly FormCase[] = [
  { name: "an array of imported constants", target: "[Position, Shield]", form: "hoistable" },
  {
    name: "an object whose axes are arrays of constants",
    target: "{ all: [Position], any: [Shield], none: [Stunned] }",
    form: "hoistable",
  },
  { name: "a constant a module re-exports", target: "[Speed]", form: "hoistable" },
  { name: "a constant destructured from components()", target: "[Glow]", form: "hoistable" },
  {
    name: "a constant a module re-exports, read off a namespace import",
    target: "[barrel.Speed]",
    form: "hoistable",
  },
  {
    name: "a class",
    declarations: 'declare class Marker {\n  static readonly __ecstatic_name: "Marker";\n}\n',
    target: "[Marker]",
    form: "hoistable",
  },
  {
    name: "a constant local to a function",
    target: "[Local]",
    source:
      'function run(): void {\n  const Local = component("Local");\n  query(world, [Local], () => {});\n}\n',
    form: "kept",
  },
  {
    name: "a class local to a function",
    target: "[Marker]",
    source:
      'function run(): void {\n  class Marker {\n    static readonly __ecstatic_name = "Marker";\n  }\n  query(world, [Marker], () => {});\n}\n',
    form: "kept",
  },
  {
    name: "a constant local to a loop outside any function",
    target: "[each]",
    source: "for (const each of [Position, Position]) {\n  query(world, [each], () => {});\n}\n",
    form: "kept",
  },
  {
    name: "a none element local to a function",
    target: "{ all: [Position], none: [Local] }",
    source:
      'function run(): void {\n  const Local = component("Local");\n  query(world, { all: [Position], none: [Local] }, () => {});\n}\n',
    form: "kept",
  },
  {
    name: "a let",
    declarations: "let held = Position;\n",
    target: "[held]",
    form: "kept",
  },
  { name: "an import of a let", target: "[Current]", form: "kept" },
  { name: "a let read off a namespace import", target: "[swapped.Current]", form: "kept" },
  {
    name: "a member of a constant holding a namespace",
    declarations: "const held = parts;\n",
    target: "[held.Velocity]",
    form: "kept",
  },
  {
    name: "a spread element",
    declarations: "const wanted = [Position] as const;\n",
    target: "[...wanted]",
    form: "kept",
  },
  {
    name: "a spread property",
    declarations: "const wanted = { all: [Position] } as const;\n",
    target: "{ ...wanted, none: [Stunned] }",
    form: "kept",
  },
  {
    name: "an axis that is not an array literal",
    declarations: "const wanted = [Position] as const;\n",
    target: "{ all: wanted }",
    form: "kept",
  },
  {
    name: "a key that is no axis",
    declarations: "declare function log(): readonly [typeof Stunned];\n",
    target: "{ all: [Position], some: log() }",
    form: "kept",
  },
  {
    name: "a constant holding the target",
    declarations: "const wanted = [Position] as const;\n",
    target: "wanted",
    form: "non-literal",
  },
  {
    name: "a call returning the target",
    declarations: "declare function pick(): readonly [typeof Position];\n",
    target: "pick()",
    form: "non-literal",
  },
];

const VIEW_SOURCE = `query(world, { all: [Position, Boost], any: [Shield, Stunned], none: [Velocity] }, (e: any) => {
  visit([e.Position.x, e.Shield.hp, e.Boost, e.Stunned]);
  visit([e.Velocity.dx, e.Position.z, e.ChildOf, e.toString()]);
});
`;

const SPAWN_SOURCE = `declare const ships: Storage<Ship>;
query(world, [Velocity], () => {
  spawn(ships);
});
`;

const CONSULTED_SOURCE = "query(world, [Speed], () => {});\n";

/** A case's file text: its `source`, else a `query` over its `target` after its `declarations`. */
function querySource({ declarations = "", target, source }: TargetCase): string {
  return source ?? `${declarations}query(world, ${target}, () => {});\n`;
}

const SOURCES = [
  ...[...RESOLVED_CASES, ...UNRESOLVED_CASES, ...FORM_CASES].map(querySource),
  VIEW_SOURCE,
  SPAWN_SOURCE,
  CONSULTED_SOURCE,
];

const CASE_STEM = "app/query/case";

let root = "";
let session: Session;
let view: ProjectView;

beforeAll(async () => {
  ({ root, session, view } = await openProject(
    runtimeProject({
      ...SHARED_ARCHETYPE_FILES,
      ...MODULES,
      ...caseFiles(CASE_STEM, SOURCES, CASE_PRELUDE),
    }),
  ));
}, SPAWN_TIMEOUT_MS);

afterAll(() => closeProject(session));

/** The one `query` site of a case file, with the table its node IDs index. */
interface QuerySite {
  readonly site: Site;
  readonly table: NodeTable;
  /** The offset in the case file of the first occurrence of `mark`. */
  readonly offsetOf: (mark: string) => number;
}

/** Analyzes the case file holding `source` and gives its `query` site. */
async function querySite(source: string): Promise<QuerySite> {
  const file = await view.sourceFile(
    projectPath(root, caseFile(CASE_STEM, SOURCES.indexOf(source))),
  );
  const { sites, table } = await analyze(view.checker, file, new PackageRoots());
  const site = sites.find(({ op }) => op === "query");
  if (site === undefined) throw new Error(`the case holds no query site: ${source}`);
  return {
    site,
    table,
    offsetOf: (mark) => locate(sourceFileName(file), file.text, mark).offset,
  };
}

describe("query target analysis", () => {
  it.each(RESOLVED_CASES)("reports the components of $name", async (testCase) => {
    const { site } = await querySite(querySource(testCase));

    expect({
      components: site.target?.components,
      shapes: site.shapes,
      reasons: site.reasons,
    }).toStrictEqual({ components: testCase.want, shapes: [], reasons: [] });
  });

  it.each(UNRESOLVED_CASES)(
    "records an unresolved shape for a target that $name",
    async (testCase) => {
      const { site } = await querySite(querySource(testCase));

      expect({ components: site.target?.components, reasons: site.reasons }).toStrictEqual({
        components: undefined,
        reasons: ["SHAPE_UNRESOLVED"],
      });
    },
  );

  it.each(FORM_CASES)("reports a target of $name as $form", async (testCase) => {
    const { site, table } = await querySite(querySource(testCase));

    const { target } = site;
    expect({
      form: target?.form,
      node: target === undefined ? undefined : table.node(target.node)?.getText(),
    }).toStrictEqual({ form: testCase.form, node: testCase.target });
  });

  it("lists the files a component is re-exported from and declared in", async () => {
    const { site } = await querySite(CONSULTED_SOURCE);

    const listed = site.declarationFiles
      .map((path) => relativePath(root, path))
      .filter((path) => path.startsWith("app/"));
    expect(listed).toStrictEqual(["app/barrel.ts", "app/components.ts"]);
  });

  it("reports only the view keys that name no all or any component as escapes", async () => {
    const { site, table, offsetOf } = await querySite(VIEW_SOURCE);

    expect(
      site.callback?.escapes.map(({ kind, node }) => ({
        kind,
        start: table.node(node)?.getStart(),
      })),
    ).toStrictEqual(
      ["e.Velocity", "e.Position.z", "e.ChildOf", "e.toString"].map((mark) => ({
        kind: "key",
        start: offsetOf(mark),
      })),
    );
  });

  it("reports the tags of both axes as tags", async () => {
    const { site } = await querySite(VIEW_SOURCE);

    expect(
      site.callback?.viewUses.filter(({ kind }) => kind === "tag").map(({ comp }) => comp),
    ).toStrictEqual(["Boost", "Stunned"]);
  });

  it("reports a spawn into a storage the target cannot match as a hazard", async () => {
    const { site, table, offsetOf } = await querySite(SPAWN_SOURCE);

    expect({
      hazards: site.callback?.hazards.map((node) => table.node(node)?.getStart()),
      spawnTargets: site.callback?.spawnTargets,
    }).toStrictEqual({ hazards: [offsetOf("spawn(ships)")], spawnTargets: [] });
  });
});
