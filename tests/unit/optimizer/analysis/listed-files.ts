import { analyze } from "../../../../src/plugin/optimizer/analysis/analyze.js";
import { PackageRoots } from "../../../../src/plugin/optimizer/analysis/roots.js";
import {
  openProject,
  type OpenProject,
  projectPath,
  relativePath,
  runtimeProject,
} from "../project.js";

/** The file every case writes its calls in. */
const MAIN = "app/main.ts";

/** The app module that declares the components and archetypes the cases import. */
export const ECS = "app/ecs.ts";

/** The runtime's entry as a file under `app/` imports it. */
export const RUNTIME = "../src/ecstatic/index.js";

/** App files every case can import, beside its own. */
export const APP_FILES: Readonly<Record<string, string>> = {
  [ECS]: `import { Archetype, archetype, component } from "${RUNTIME}";

export const Position = component("Position", { x: 0, y: 0 });
export const Velocity = component("Velocity", { dx: 0, dy: 0 });
export const Stunned = component("Stunned");
export const Enemy = archetype([Position, Velocity], [Stunned]);
export class Ship extends Archetype([Position], [Stunned]) {}
`,
  "app/stores.ts": `import type { Storage } from "${RUNTIME}";
import type { Enemy } from "./ecs.js";

export declare const enemies: Storage<typeof Enemy>;
`,
  "app/tags.ts": `import { component } from "${RUNTIME}";

export const Frozen = component("Frozen");
`,
  "app/tag-alias.ts": `import { Frozen } from "./tags.js";

export const Cold = Frozen;
`,
  "app/base.ts": "export interface Base {\n  nested: { deep: number };\n}\n",
  "app/config-type.ts": `import type { Base } from "./base.js";

export interface Config extends Base {
  value: number;
}
`,
  "app/config.ts": `import type { Config } from "./config-type.js";

export declare const config: Config;
`,
  "app/values.ts": `export const amount: number = 1;
export const nothing = undefined;
export const boxed = { valueOf: (): number => 1 };
export const spot = { x: 1 };
export const inner = { deep: { n: 1 } };
`,
};

/** A main file with the app files the site of its first `each` call lists. */
export interface ListedCase {
  readonly name: string;
  readonly source: string;
  /** The files served beside {@link APP_FILES}, keyed by project-relative path. */
  readonly texts?: Readonly<Record<string, string>>;
  /** Paths relative to the project root, sorted. */
  readonly expected: readonly string[];
}

/** Opens the project every case replaces the main file of. */
export function openListedProject(): Promise<OpenProject> {
  return openProject(runtimeProject({ ...APP_FILES, [MAIN]: "export {};\n" }));
}

/** The files each `each` site of a main file lists, relative to the project, in the site's order. */
type SiteFiles = readonly (readonly string[])[];

/**
 * Serves a case's files in one snapshot of the project.
 *
 * @param project - The project whose main file is replaced.
 * @param testCase - The main file and the files served beside it.
 * @param roots - The package roots every analysis shares.
 * @returns Analyzes that snapshot's main file on each call and gives the files its sites list.
 */
export async function siteLister(
  { root, session }: OpenProject,
  { source, texts = {} }: Pick<ListedCase, "source" | "texts">,
  roots = new PackageRoots(),
): Promise<() => Promise<SiteFiles>> {
  const served = Object.entries({ ...texts, [MAIN]: source });
  const view = await session.update(
    Object.fromEntries(served.map(([rel, text]) => [projectPath(root, rel), text])),
  );
  const file = await view.sourceFile(projectPath(root, MAIN));
  return async () => {
    const { sites } = await analyze(view.checker, file, roots);
    return sites
      .filter(({ op }) => op === "each")
      .map(({ declarationFiles }) => declarationFiles.map((path) => relativePath(root, path)));
  };
}

/** The files each `each` site of a case's main file lists, from one analysis of it. */
export async function listedFiles(
  project: OpenProject,
  testCase: Pick<ListedCase, "source" | "texts">,
  roots?: PackageRoots,
): Promise<SiteFiles> {
  const list = await siteLister(project, testCase, roots);
  return await list();
}

/** The files under `app/` the first `each` site of a case's main file lists, in the site's order. */
export async function listedAppFiles(
  project: OpenProject,
  testCase: Pick<ListedCase, "source" | "texts">,
  roots?: PackageRoots,
): Promise<readonly string[]> {
  const [files] = await listedFiles(project, testCase, roots);
  if (files === undefined) throw new Error(`the main file holds no each site: ${testCase.source}`);
  return files.filter((rel) => rel.startsWith("app/"));
}
