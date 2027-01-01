import type { CallExpression, Expression, Node, SourceFile } from "typescript/ast";
import {
  isArrayLiteralExpression,
  isCallExpression,
  isClassDeclaration,
  isIdentifier,
  isObjectLiteralExpression,
  isPropertyAccessExpression,
  isSourceFile,
  isSpreadElement,
  isVariableDeclaration,
  isVariableStatement,
} from "typescript/ast/is";

import {
  type Checker,
  type CheckerSymbol,
  declarationsOf,
  resolveSymbol,
  sourceFileName,
} from "../compiler.js";
import {
  type Callback,
  componentKey,
  type Filter,
  iterates,
  matchesArgCount,
  type NodeID,
  type QueryAxis,
  type QueryComponent,
  type QueryTarget,
  type Reason,
  type Site,
} from "../facts.js";
import { NodeTable } from "../nodes.js";
import { nodePosition } from "../position.js";
import { declarationKind, type InlineCallback } from "../syntax.js";
import { type CallbackScope, inlineCallback, prepareCallback } from "./callback.js";
import { isModule } from "./checker-fields.js";
import { calleeFiles, unnamedCalleeFiles } from "./consulted.js";
import { type FilterReading, literalElements, readFilter } from "./filter.js";
import { statementContext } from "./roles.js";
import { hasDroppableCallee, type PackageRoots, type Recognized, recognize } from "./roots.js";
import {
  resolveShapes,
  resolveTargetAxes,
  type ShapeResolution,
  type TargetAxes,
} from "./shape.js";
import { bindingOwner } from "./type-sources.js";

/** The ecstatic call sites of one source file, with the node table their node IDs index. */
export interface FileAnalysis {
  /**
   * The top-level sites in source order; a site inside an `each` or `query` is in the innermost
   * one's `nested`.
   */
  readonly sites: readonly Site[];
  /**
   * The files whose edit can turn a call that names nothing yet into a site, in no order and with
   * duplicates, listed as {@link Site.declarationFiles} lists a site's.
   */
  readonly unnamed: readonly string[];
  readonly table: NodeTable;
}

/**
 * Reports the ecstatic call sites of a file in source order. A site found inside an `each` or
 * `query` call is listed in the `nested` of the innermost one, not at the top level. A file inside
 * an ecstatic package's runtime (its `src/` or `dist/`) yields no sites, so the runtime never
 * rewrites its own calls.
 *
 * Every query the file needs is issued concurrently; the nodes the sites report are then
 * registered depth-first in source order, so analyzing the same file again gives equal sites.
 *
 * @param checker - Checker of the program holding `file`.
 * @param file - The file to analyze.
 * @param roots - The package root cache, shared across the files of a run.
 * @returns The sites, the table their node IDs index, and the files that can add a site.
 * @throws When a consulted declaration's source file is no longer available, or the compiler
 *   process has exited.
 */
export async function analyze(
  checker: Checker,
  file: SourceFile,
  roots: PackageRoots,
): Promise<FileAnalysis> {
  const table = new NodeTable();
  if (roots.runtimeRoot(sourceFileName(file)) !== undefined)
    return { sites: [], unnamed: [], table };
  const calls = callsIn(file);
  const found = new Map<Node, RecognizedCall>();
  const unnamed: string[] = [];
  await Promise.all(
    calls.map(async (call) => {
      const site = await recognize(checker, roots, call);
      if (site === undefined) {
        unnamed.push(...(await unnamedCalleeFiles(checker, call.expression, roots)));
        return;
      }
      found.set(call, { ...site, call, files: await calleeFiles(checker, call.expression, roots) });
    }),
  );
  const drafts: Draft[] = [];
  collect(file, found, table, drafts);
  const scope: CallbackScope = { checker, roots, table, file };
  const prepared = await Promise.all(drafts.map(async (draft) => prepareTree(scope, draft)));
  return { sites: prepared.map(finish), unnamed, table };
}

/** A call into an ecstatic runtime, with its node. */
interface RecognizedCall extends Recognized {
  readonly call: CallExpression;
  /** The app files its callee is read through. */
  readonly files: readonly string[];
}

/** A recognized call, its node registered, before its facts are gathered. */
interface Draft extends RecognizedCall {
  readonly id: NodeID;
  readonly callback: InlineCallback | undefined;
  /** The drafts whose innermost enclosing `each` or `query` is this one, in source order. */
  readonly nested: Draft[];
}

/**
 * A site whose queries have all answered, the nodes of its filter and callback not yet registered.
 */
interface PreparedSite {
  readonly site: Site;
  readonly registerFilter: (() => Filter) | undefined;
  readonly registerCallback: (() => Callback) | undefined;
  readonly nested: readonly PreparedSite[];
}

/**
 * Lists the call expressions under a node.
 *
 * @param node - The node to search.
 * @param calls - The list the calls are appended to.
 * @returns `calls`, holding every call under `node` in source order.
 */
function callsIn(node: Node, calls: CallExpression[] = []): CallExpression[] {
  node.forEachChild((child) => {
    if (isCallExpression(child)) calls.push(child);
    callsIn(child, calls);
  });
  return calls;
}

/**
 * Appends the drafts in a subtree, in source order, registering each call. The drafts inside an
 * iteration call become nested drafts of the innermost one: a loop replaces the whole
 * call, so the planner has to see every site the call holds. The drafts inside any other call follow
 * its own at the same level.
 *
 * @param node - The subtree's root.
 * @param found - The recognized calls of the file, keyed by node.
 * @param table - The file's node table.
 * @param drafts - The list the drafts are appended to.
 */
function collect(
  node: Node,
  found: ReadonlyMap<Node, RecognizedCall>,
  table: NodeTable,
  drafts: Draft[],
): void {
  const recognized = found.get(node);
  if (recognized === undefined) {
    node.forEachChild((child) => {
      collect(child, found, table, drafts);
    });
    return;
  }
  const callback = inlineCallback(recognized.call, recognized.op);
  const draft: Draft = { ...recognized, id: table.register(node), callback, nested: [] };
  drafts.push(draft);
  const held = iterates(recognized.op) ? draft.nested : drafts;
  node.forEachChild((child) => {
    collect(child, found, table, held);
  });
}

/**
 * Gathers the facts of a draft and of every draft nested in it, concurrently.
 *
 * @param scope - The file, with the checker, root cache, and node table.
 * @param draft - The draft to prepare.
 * @returns The prepared site and its prepared nested sites.
 * @throws When a consulted declaration's source file is no longer available, or the compiler
 *   process has exited.
 */
async function prepareTree(scope: CallbackScope, draft: Draft): Promise<PreparedSite> {
  const [own, nested] = await Promise.all([
    prepareSite(scope, draft),
    Promise.all(draft.nested.map(async (inner) => prepareTree(scope, inner))),
  ]);
  return { ...own, nested };
}

/** The argument count of the `each` overload that takes a filter: `each(storages, filter, callback)`. */
const FILTERED_EACH_ARG_COUNT = 3;

/**
 * Gathers the facts of one site: its argument count, whether an iteration call keeps its runtime form
 * for its callee, how an `each` passes its storages and filter and what they resolve to, how a `query`
 * passes its target and which components the target names, and the queries its inline callback needs.
 * Its declaration files leave out the file holding the call, and take in those its callee, and that
 * of every ecstatic call nested in it, is read through.
 *
 * @param scope - The file, with the checker, root cache, and node table.
 * @param draft - The draft of the site.
 * @returns The site, with no filter, callback, or nested sites yet, and the registrations of its
 *   filter and callback.
 * @throws When a consulted declaration's source file is no longer available, or the compiler process
 *   has exited.
 */
async function prepareSite(
  scope: CallbackScope,
  draft: Draft,
): Promise<Omit<PreparedSite, "nested">> {
  const { call, op } = draft;
  const pos = nodePosition(scope.file, call);
  const args = call.arguments;
  // A spread passes a number of arguments the source does not show, so it matches no overload.
  const mismatch =
    iterates(op) && (args.some(isSpreadElement) || !matchesArgCount(op, args.length));
  const kept = iterates(op) && !mismatch && !(await hasDroppableCallee(scope.checker, call));
  // A call that keeps its runtime form never needs what its arguments resolve to.
  const reading = mismatch || kept ? NO_READING : await readArguments(scope, draft);
  const reasons: Reason[] = mismatch ? ["ARG_COUNT"] : [];
  if (kept) reasons.push("OP_NOT_REWRITTEN");
  if (reading.reason !== undefined) reasons.push(reading.reason);
  const site: Site = {
    callback: undefined,
    reasons,
    nested: [],
    shapes: reading.shapes,
    declarationFiles: [...reading.declarationFiles],
    root: draft.root,
    pos,
    call: draft.id,
    op,
    context: statementContext(call),
    arrayLiteral: reading.arrayLiteral,
    target: reading.target,
  };
  const registerCallback =
    draft.callback === undefined
      ? undefined
      : await prepareCallback(scope, site, draft.callback, reading.target?.components);
  const consulted = new Set([
    ...site.declarationFiles,
    ...withNested(draft).flatMap(({ files }) => files),
  ]);
  consulted.delete(pos.file);
  return {
    site: { ...site, declarationFiles: [...consulted].toSorted() },
    registerFilter: reading.filter?.register,
    registerCallback,
  };
}

/** Lists a draft and every draft nested in it, at any depth. */
function withNested(draft: Draft): Draft[] {
  return [draft, ...draft.nested.flatMap(withNested)];
}

/** What the arguments of an `each` or `query` call, its callback left out, resolve to. */
interface ArgumentsReading extends ShapeResolution {
  /** The filter argument's reading; undefined when the call passes none, and for a `query`. */
  readonly filter: FilterReading | undefined;
  /** The target argument; undefined for any call but a `query` whose arguments are read. */
  readonly target: QueryTarget | undefined;
  /** The declaration files every reading consulted, sorted and without duplicates. */
  readonly declarationFiles: readonly string[];
  readonly arrayLiteral: boolean;
}

/**
 * The reading of a call whose arguments are not read: one that does not iterate, keeps its runtime
 * form, or has an argument count that matches no overload.
 */
const NO_READING: ArgumentsReading = {
  shapes: [],
  reason: undefined,
  filter: undefined,
  target: undefined,
  declarationFiles: [],
  arrayLiteral: false,
};

/**
 * Reads the arguments of a call by its op.
 *
 * @param scope - The file, with the checker, root cache, and node table.
 * @param draft - The draft of the call, whose argument count an overload of its op accepts.
 * @returns The reading, {@link NO_READING} for an op that does not iterate.
 * @throws When a consulted declaration's source file is no longer available, or the compiler process
 *   has exited.
 */
async function readArguments(scope: CallbackScope, draft: Draft): Promise<ArgumentsReading> {
  const args = draft.call.arguments;
  const [first, second] = args;
  if (draft.op === "each" && first !== undefined) {
    const filter = args.length === FILTERED_EACH_ARG_COUNT ? second : undefined;
    return await readEach(scope, first, filter);
  }
  if (draft.op === "query" && second !== undefined) return await readQuery(scope, second);
  return NO_READING;
}

/**
 * Reads the target of a `query` call.
 *
 * @param scope - The file, with the checker, root cache, and node table.
 * @param targetArg - The call's target argument.
 * @returns The target's reading, with `SHAPE_UNRESOLVED` when its type does not pin its components.
 * @throws When a consulted declaration's source file is no longer available, or the compiler process
 *   has exited.
 */
async function readQuery(scope: CallbackScope, targetArg: Expression): Promise<ArgumentsReading> {
  const { target, declarationFiles } = await readQueryTarget(scope.checker, targetArg, scope.roots);
  return {
    ...NO_READING,
    target,
    reason: target.components === undefined ? "SHAPE_UNRESOLVED" : undefined,
    declarationFiles,
  };
}

/**
 * Resolves the storages and reads the filter of an `each` call.
 *
 * @param scope - The file, with the checker, root cache, and node table.
 * @param storages - The call's storages argument.
 * @param filterArg - The call's filter argument; undefined when it passes none.
 * @returns The storages' shapes or the reason they did not resolve, and the filter's reading,
 *   with the files both consulted.
 * @throws When a consulted declaration's source file is no longer available, or the compiler process
 *   has exited.
 */
async function readEach(
  scope: CallbackScope,
  storages: Expression,
  filterArg: Expression | undefined,
): Promise<ArgumentsReading> {
  const [resolution, filter] = await Promise.all([
    resolveShapes(scope.checker, storages, scope.roots),
    filterArg === undefined
      ? undefined
      : readFilter(scope.checker, scope.table, filterArg, scope.roots),
  ]);
  const declarationFiles = new Set([
    ...resolution.declarationFiles,
    ...(filter?.declarationFiles ?? []),
  ]);
  return {
    ...resolution,
    filter,
    target: undefined,
    declarationFiles: [...declarationFiles].toSorted(),
    arrayLiteral: isArrayLiteralExpression(storages),
  };
}

/**
 * Registers the filter and the callback nodes of a prepared site, in that source order, then those
 * of its nested sites, depth-first.
 *
 * @param prepared - The prepared site.
 * @returns The finished site.
 */
function finish(prepared: PreparedSite): Site {
  const filter = prepared.registerFilter?.();
  const callback = prepared.registerCallback?.();
  return { ...prepared.site, filter, callback, nested: prepared.nested.map(finish) };
}

/** A `query` call's target argument, read. */
interface QueryTargetReading {
  readonly target: QueryTarget;
  /** The declaration files the reading consulted, sorted and without duplicates. */
  readonly declarationFiles: readonly string[];
}

/**
 * Reads a `query` call's target argument. Its components come from its static type, whatever the
 * expression; whether it is hoistable comes from its syntax and the declarations its elements
 * resolve to.
 *
 * @param checker - Checker of the program holding `target`.
 * @param target - The call's target argument.
 * @param roots - The package roots, whose runtime files the reading consults but does not follow.
 * @returns The reading, with the declaration files it consulted.
 * @throws When a consulted declaration's source file is no longer available, or the compiler process
 *   has exited.
 */
async function readQueryTarget(
  checker: Checker,
  target: Expression,
  roots: PackageRoots,
): Promise<QueryTargetReading> {
  const [{ axes, declarationFiles }, hoistable] = await Promise.all([
    resolveTargetAxes(checker, target, roots),
    isHoistable(checker, target),
  ]);
  const components = axes === undefined ? undefined : queryComponents(axes);
  return { target: { hoistable, components }, declarationFiles };
}

/**
 * Lists the components of a target's axes, the `all` axis first. A component named more than once is
 * listed once, under `all` when that axis names it.
 *
 * @param axes - The components of each axis.
 * @returns The components, or undefined when a view key would not say what it reads: two different
 *   components share a name, or an `any` component is named after an `Object.prototype` member,
 *   which the runtime view of a storage without the component inherits.
 */
function queryComponents(axes: TargetAxes): QueryComponent[] | undefined {
  if (axes.any.some(({ name }) => Object.hasOwn(Object.prototype, name))) return undefined;
  const byName = new Map<string, QueryComponent>();
  const order: readonly QueryAxis[] = ["all", "any"];
  const named = order.flatMap((axis) => axes[axis].map((read) => ({ ...read, axis })));
  for (const component of named) {
    const listed = byName.get(component.name);
    if (listed === undefined) byName.set(component.name, component);
    else if (componentKey(listed) !== componentKey(component)) return undefined;
  }
  return [...byName.values()];
}

/**
 * Whether a target is hoistable, by its syntax and by the declarations its elements resolve to.
 *
 * @param checker - Checker of the program holding `target`.
 * @param target - The target argument.
 * @returns {@link QueryTarget.hoistable}.
 * @throws When a declaration's source file is no longer available, or the compiler process has
 *   exited.
 */
async function isHoistable(checker: Checker, target: Expression): Promise<boolean> {
  if (!isArrayLiteralExpression(target) && !isObjectLiteralExpression(target)) return false;
  const elements = literalElements(target);
  if (elements === undefined) return false;
  const fixed = await Promise.all(
    elements.map(async ({ node }) => await readsModuleConstant(checker, node)),
  );
  return fixed.every(Boolean);
}

/**
 * Whether an element gives the same value on every evaluation in a run of its file: it reads a
 * module-level `const` or class, by name or as a member of a namespace import.
 *
 * @param checker - Checker of the program holding `element`.
 * @param element - The element.
 * @returns Whether it reads one.
 * @throws When a declaration's source file is no longer available, or the compiler process has
 *   exited.
 */
async function readsModuleConstant(checker: Checker, element: Expression): Promise<boolean> {
  const declarations = await declarationsOf(await elementSymbol(checker, element));
  return declarations.some((declaration) => isModuleConstant(declaration));
}

/**
 * The declaring symbol an element names, every import and re-export followed.
 *
 * @param checker - Checker of the program holding `element`.
 * @param element - The element.
 * @returns The symbol, or undefined when `element` is neither an identifier nor a member of a
 *   namespace import.
 * @throws When the compiler process has exited.
 */
async function elementSymbol(
  checker: Checker,
  element: Expression,
): Promise<CheckerSymbol | undefined> {
  if (isIdentifier(element)) return await resolveSymbol(checker, element);
  if (!isPropertyAccessExpression(element) || !isIdentifier(element.expression)) return undefined;
  const receiver = await resolveSymbol(checker, element.expression);
  return isModule(receiver) ? await resolveSymbol(checker, element.name) : undefined;
}

/**
 * Whether a declaration is a class or `const` statement at the top level of its file. A `const` in a
 * block or loop there is not: it can be bound anew each time the block runs.
 *
 * @param declaration - The declaration; a destructured name's is its binding element.
 * @returns Whether its binding never changes once the file has run.
 */
function isModuleConstant(declaration: Node): boolean {
  if (isClassDeclaration(declaration)) return isSourceFile(declaration.parent);
  const variable = bindingOwner(declaration);
  if (!isVariableDeclaration(variable)) return false;
  const list = variable.parent;
  return (
    declarationKind(list) === "const" &&
    isVariableStatement(list.parent) &&
    isSourceFile(list.parent.parent)
  );
}
