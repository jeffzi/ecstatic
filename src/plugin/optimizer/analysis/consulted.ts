/**
 * Static types read with the files that decide them: each read records the declaration files an
 * edit to which could change what it returns, so a rewrite that depends on the type is redone.
 */

import type { Expression, Node } from "typescript/ast";
import { isIdentifier, isPropertyAccessExpression } from "typescript/ast/is";

import { type Checker, resolveSymbol, type Type, typeAtLocation } from "../compiler.js";
import { type InlineCallback, skipWrappers } from "../syntax.js";
import { isModule } from "./checker-fields.js";
import { calleeName, type PackageRoots } from "./roots.js";
import { type Part, sourceGraph, type Sources } from "./source-graph.js";

/**
 * The static type of an expression or binding pattern. The checker types a value declared in another
 * file, an imported one, a property of an imported object, or the result of calling an imported
 * function, from that file, so the files declaring `node` and every identifier under it are
 * consulted, with every module that re-exports one of them on the way to its declaration. Each
 * identifier is also followed into its declaration, in whichever file that is, since an edit to a
 * file that declaration reads changes its type too: a variable's, parameter's, or class property's
 * annotation and initializer (through a destructuring pattern to the variable or parameter it
 * belongs to), a loop variable's iterated expression, an unannotated parameter's enclosing
 * statement, a function's, method's, or getter's return type annotation or else its body, an alias's
 * aliased type, and any other declaration's enclosing statement. A variable or property is also
 * followed into each place of the reading file that names it, or a copy of it, and can narrow or
 * assign it. The declarations of the type itself are followed too, whatever gave it to `node`.
 * Of a module, the names read off it are followed, or everything it exports when it is read whole. A
 * declaration in a dependency, the ecstatic runtime or a file under `node_modules`, is not followed:
 * no edit in the app changes what it reads. It is still consulted, except a runtime file reached
 * through the type itself.
 *
 * @param checker - Checker of the program holding `node`.
 * @param node - The expression or binding pattern to type.
 * @param files - The consulted declaration files, which the files declaring `node` and the
 *   identifiers under it, and under the declarations those name, join.
 * @param roots - The package roots, which locate the ecstatic runtime.
 * @returns Its static type.
 * @throws When a declaring file is no longer available, or the compiler process has exited.
 */
export async function consultedType(
  checker: Checker,
  node: Node,
  files: Set<string>,
  roots: PackageRoots,
): Promise<Type> {
  return await walkedType({ checker, roots, files, followed: new Set() }, node);
}

/**
 * The static type of an expression or binding pattern, consulting the files {@link consultedType}
 * does as part of a walk that several reads share, so none follows a declaration again.
 *
 * @param walk - The walk. When its reads run concurrently, its files are complete only once all of
 *   them settle.
 * @param node - The expression or binding pattern to type.
 * @returns Its static type.
 * @throws When a declaring file is no longer available, or the compiler process has exited.
 */
export async function walkedType(walk: ReadWalk, node: Node): Promise<Type> {
  const graph = sourceGraph(walk.checker, walk.roots);
  const [type] = await Promise.all([
    typeAtLocation(walk.checker, node),
    follow(walk, { files: [], parts: [graph.read(node)] }),
  ]);
  await follow(walk, { files: [], parts: [graph.type(type)] }, { appOnly: true });
  return type;
}

/**
 * The app files a call's callee is read through: each module that re-exports it or its namespace,
 * and the files declaring what its receiver reads.
 *
 * @param checker - Checker of the program holding `callee`.
 * @param callee - The callee of a call into an ecstatic runtime.
 * @param roots - The package roots, which locate the ecstatic runtime.
 * @returns The files, without those of an ecstatic runtime.
 * @throws When a declaring file is no longer available, or the compiler process has exited.
 */
export async function calleeFiles(
  checker: Checker,
  callee: Expression,
  roots: PackageRoots,
): Promise<string[]> {
  const files = new Set<string>();
  const walk: ReadWalk = { checker, roots, files, followed: new Set() };
  const parts = [sourceGraph(checker, roots).read(callee)];
  await follow(walk, { files: [], parts }, { appOnly: true });
  return [...files];
}

/**
 * The app files an edit of which can make a callee name an ecstatic op, for a callee that names
 * nothing yet: an import, or a member of a namespace import, that no module exports.
 *
 * @param checker - Checker of the program holding `callee`.
 * @param callee - The callee of a call that is no call into an ecstatic runtime.
 * @param roots - The package roots, which locate the ecstatic runtime.
 * @returns The files; none when the callee names something, or is read off no import.
 * @throws When a declaring file is no longer available, or the compiler process has exited.
 */
export async function unnamedCalleeFiles(
  checker: Checker,
  callee: Expression,
  roots: PackageRoots,
): Promise<string[]> {
  const name = calleeName(callee);
  if (name === undefined || (await resolveSymbol(checker, name)) !== undefined) return [];
  const imported = isPropertyAccessExpression(callee) ? skipWrappers(callee.expression) : callee;
  if (!isIdentifier(imported)) return [];
  const resolved = await resolveSymbol(checker, imported);
  if (resolved !== undefined && !isModule(resolved)) return [];
  return await calleeFiles(checker, callee, roots);
}

/** A walk of what one read, or several that share it, depends on. */
export interface ReadWalk {
  readonly checker: Checker;
  readonly roots: PackageRoots;
  /** The consulted declaration files, which the declaring files join. */
  readonly files: Set<string>;
  /** The marks of the parts the walk already followed. */
  readonly followed: Set<object>;
  /**
   * The iteration callback the reads are in. The shapes its call iterates decide the types of its
   * unannotated parameters, and resolving them consulted their files, so its call is not read again.
   */
  readonly callback?: InlineCallback;
}

interface FollowOptions {
  /** Whether the files of an ecstatic runtime are left out. */
  readonly appOnly: boolean;
}

/**
 * Adds the files `start`, and every part it leads to, depends on. Parts an earlier walk resolved are
 * followed without waiting.
 *
 * @param walk - The walk, whose consulted files the declaring files join.
 * @param start - Where to start; a part the walk already followed is skipped.
 * @param options - Whether the runtime's files are left out.
 * @throws When a declaring file is no longer available, or the compiler process has exited.
 */
async function follow(
  walk: ReadWalk,
  start: Sources,
  options: FollowOptions = { appOnly: false },
): Promise<void> {
  const { files, followed, roots, callback } = walk;
  const { appOnly } = options;
  const unresolved: Part[] = [];
  const ahead: Part[] = [];
  const enter = (sources: Sources): void => {
    for (const file of sources.files) {
      if (!appOnly || roots.runtimeRoot(file) === undefined) files.add(file);
    }
    for (const part of sources.parts) ahead.push(part);
  };
  const visit = (part: Part): void => {
    if (part.parameterOf !== undefined && part.parameterOf === callback) return;
    const mark = part.mark(appOnly);
    if (followed.has(part) || followed.has(mark)) return;
    followed.add(mark);
    if (part.sources === undefined) unresolved.push(part);
    else enter(part.sources);
  };
  enter(start);
  for (let part = ahead.pop(); part !== undefined; part = ahead.pop()) visit(part);
  await Promise.all(unresolved.map(async (part) => follow(walk, await part.resolve(), options)));
}
