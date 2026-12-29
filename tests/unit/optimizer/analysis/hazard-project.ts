import {
  type ArrowFunction,
  type FunctionExpression,
  getTouchingPropertyName,
} from "typescript/ast";
import {
  isArrowFunction,
  isCallExpression,
  isFunctionExpression,
  isIdentifier,
} from "typescript/ast/is";

import type { HazardScope } from "../../../../src/plugin/optimizer/analysis/hazard.js";
import { PackageRoots } from "../../../../src/plugin/optimizer/analysis/roots.js";
import { resolveShapes } from "../../../../src/plugin/optimizer/analysis/shape.js";
import { resolveSymbol } from "../../../../src/plugin/optimizer/compiler.js";
import { isThisParameter } from "../../../../src/plugin/optimizer/syntax.js";
import {
  caseFile,
  caseFiles,
  closeProject,
  type OpenProject,
  openProject,
  projectPath,
  runtimeProject,
  SHARED_ARCHETYPE_FILES,
} from "../project.js";

/**
 * Opens every case file: the runtime API, the shared archetypes and components, and the values the
 * cases use.
 */
const PRELUDE = `import { archetype, component, createWorld, each, getStorage, ref, register, type Storage, type World } from "../../src/ecstatic/index.js";
import type { ArchetypeDescriptor } from "../../src/ecstatic/archetype.js";
import type { ComponentDescriptor } from "../../src/ecstatic/component.js";
import { Enemy, Hull, Linked, Ship } from "../archetypes.js";
import { Position } from "../position.js";
import { Velocity } from "../components.js";
declare global {
	interface Disposable {}
}
import {
	alive,
	countSources,
	despawn,
	despawnMany,
	destroyWorld,
	disable,
	disableMany,
	enable,
	enableMany,
	get,
	getResource,
	getSources,
	getTarget,
	has,
	hasAny,
	hasSources,
	link,
	resetResource,
	resource,
	set,
	setResource,
	spawn,
	spawnMany,
	unlink,
} from "../../src/ecstatic/index.js";
import { ChildOf, Shield, Stunned } from "../components.js";

declare function tag(strings: TemplateStringsArray): string;
declare function dec(value: unknown, context: unknown): void;
declare function make(): number;
declare const wide: Storage;
declare const maybe: object | undefined;
declare const loose: any;
class Stamp {
	at = 0;
}
class Box {
	get size(): number {
		return 1;
	}
	set size(value: number) {}
}
const box = new Box();
const plain = { size: 1 };
const visited: number[] = [];
const table = new Map<string, number>();
const stamp = new Stamp();
const Score = resource("Score", { value: 0, nested: { deep: { n: 0 } }, list: [0], table, stamp });
const world = createWorld();
let total = 0;
const enemies = register(createWorld(), Enemy);
const ships = register(createWorld(), Ship);
const hulls = register(createWorld(), Hull);
`;

/** A module whose first `each` call passes an inline callback. */
export interface HazardFreeCase {
  readonly name: string;
  readonly source: string;
}

/**
 * A module whose first `each` callback holds a hazard point at the first occurrence of each mark.
 */
export interface HazardCase extends HazardFreeCase {
  readonly marks: readonly string[];
}

const CASE_STEM = "app/case/case";

/** The inline callback of a case's first `each` call, with the scope that call gives it. */
interface Located {
  readonly scope: HazardScope;
  readonly callback: ArrowFunction | FunctionExpression;
}

/**
 * One project holding a case file per source, beside the runtime and the shared components and
 * archetypes. A test file opens it once and locates every case's callback through its one session.
 */
export class HazardProject {
  readonly #project: OpenProject;
  readonly #sources: readonly string[];
  readonly #roots = new PackageRoots();

  private constructor(project: OpenProject, sources: readonly string[]) {
    this.#project = project;
    this.#sources = sources;
  }

  /** Writes a project holding `sources`, one case file each, and opens its session. */
  static async open(sources: readonly string[]): Promise<HazardProject> {
    const project = await openProject(
      runtimeProject({ ...SHARED_ARCHETYPE_FILES, ...caseFiles(CASE_STEM, sources, PRELUDE) }),
    );
    return new HazardProject(project, sources);
  }

  /** The project directory. */
  get root(): string {
    return this.#project.root;
  }

  /** Closes the session and deletes the project. */
  async close(): Promise<void> {
    await closeProject(this.#project.session);
  }

  /**
   * Locates the inline callback of the first `each` call in a case.
   *
   * @param source - The source of the case to search.
   * @returns The callback, with the scope that call gives it: the shapes its storages resolve to
   *   and the symbol of its view parameter.
   * @throws Error when the case holds no `each` call, the call passes no storages or callback, or
   *   the callback is not inline.
   */
  async callbackIn(source: string): Promise<Located> {
    const { root, view } = this.#project;
    const file = await view.sourceFile(
      projectPath(root, caseFile(CASE_STEM, this.#sources.indexOf(source))),
    );
    const call = getTouchingPropertyName(file, file.text.indexOf("each(", PRELUDE.length)).parent;
    if (!isCallExpression(call)) throw new Error(`${source} holds no each call`);
    const [storages, callback] = call.arguments;
    if (storages === undefined || callback === undefined)
      throw new Error(`${source} passes no storages or callback`);
    if (!(isArrowFunction(callback) || isFunctionExpression(callback))) {
      throw new Error(`${source} passes no inline callback`);
    }
    const first = callback.parameters.find((param) => !isThisParameter(param));
    const [{ shapes }, symbol] = await Promise.all([
      resolveShapes(view.checker, storages, this.#roots),
      first !== undefined && isIdentifier(first.name)
        ? resolveSymbol(view.checker, first.name)
        : undefined,
    ]);
    return {
      callback,
      scope: { checker: view.checker, roots: this.#roots, shapes, view: symbol },
    };
  }
}

/**
 * The offsets in the case file holding `source` of the first occurrence in `source` of each mark.
 */
export function markOffsets(source: string, marks: readonly string[]): number[] {
  return marks.map((mark) => {
    const at = source.indexOf(mark);
    if (at < 0) throw new Error(`${JSON.stringify(mark)} is not in the case source`);
    return PRELUDE.length + at;
  });
}
