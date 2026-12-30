import {
  type CallExpression,
  type Identifier,
  ModifierFlags,
  type Node,
  type ObjectBindingPattern,
  type ParameterDeclaration,
  type SourceFile,
  type VariableDeclaration,
} from "typescript/ast";
import {
  isBindingElement,
  isBlock,
  isCallExpression,
  isFunctionDeclaration,
  isFunctionLikeDeclaration,
  isIdentifier,
  isObjectBindingPattern,
  isTaggedTemplateExpression,
  isVariableDeclaration,
} from "typescript/ast/is";

import { type Checker, type CheckerSymbol, isGlobalValue, resolveSymbol } from "../compiler.js";
import {
  addDeclarationFile,
  type ArchShape,
  type Callback,
  iterates,
  type Op,
  type ParamForm,
  type QueryComponent,
  type Site,
  type ViewEscape,
  type ViewFacts,
} from "../facts.js";
import type { NodeTable } from "../nodes.js";
import { nodePosition } from "../position.js";
import {
  boundNames,
  callbackParameters,
  type InlineCallback,
  isInlineCallback,
  isTypeOnly,
  listedStorages,
} from "../syntax.js";
import { forEachDeferred, forEachEvaluated, isNestedFunction } from "./evaluated.js";
import {
  directEvalCalls,
  functionLocalUses,
  ownReturns,
  ownVarDeclarations,
} from "./function-local.js";
import { bindsNdebug, type Hazards, hazardPoints } from "./hazard.js";
import { isNamePosition } from "./roles.js";
import { type PackageRoots, recognize } from "./roots.js";
import { prepareRowCalls } from "./row-calls.js";
import { type FoundEscape, ViewClassifier } from "./view-uses.js";

/** The file a callback belongs to, and what analyzing it reads and writes. */
export interface CallbackScope {
  readonly checker: Checker;
  readonly roots: PackageRoots;
  /** Registers the nodes the summary reports. */
  readonly table: NodeTable;
  readonly file: SourceFile;
}

/**
 * The function an iteration call passes inline as its last argument.
 *
 * @param call - The call.
 * @param op - The op `call` invokes.
 * @returns The arrow function or function expression, or undefined when the last argument is
 *   neither, when there is none, or when `op` does not iterate.
 */
export function inlineCallback(call: CallExpression, op: Op): InlineCallback | undefined {
  const last = call.arguments.at(-1);
  if (!iterates(op) || last === undefined) return undefined;
  return isInlineCallback(last) ? last : undefined;
}

/**
 * Runs every query a callback summary needs, leaving its nodes unregistered until the returned
 * function is called. Callbacks prepared concurrently resolve in no fixed order; registering them
 * afterwards in source order keeps a file's node IDs the same from one run to the next. The
 * declaration files consulted for the hazard points, the spawn targets, and the calls on the current
 * entity are added to the site before it returns.
 *
 * @param scope - The callback's file, with the checker, root cache, and node table.
 * @param site - The site of the call passing `fn`, its shapes already resolved.
 * @param fn - The callback.
 * @param components - The components a `query` call's target pins; undefined when it pins none, and
 *   for an `each`.
 * @returns A function that registers the summary's nodes in the scope's table and gives the
 *   summary.
 * @throws When a consulted declaration's source file is no longer available.
 * @throws When the compiler process has exited.
 */
export async function prepareCallback(
  scope: CallbackScope,
  site: Site,
  fn: InlineCallback,
  components?: readonly QueryComponent[],
): Promise<() => Callback> {
  const { table, checker, roots } = scope;
  const binding = bindingOf(fn, checker);
  const [classifiers, hazards, functionLocal, ndebugBound, rowCalls] = await Promise.all([
    classifyReferences(scope, viewShapes(site, fn, components), fn, binding),
    hazardsOf(scope, site.shapes, fn, binding.view),
    functionLocalUses(checker, fn),
    bindsNdebug(checker, fn.parent),
    prepareRowCalls({ checker, roots, site, view: binding.view }, fn),
  ]);
  for (const call of directEvalCalls(fn)) {
    for (const classifier of classifiers) classifier.escape(call, "eval");
  }
  for (const file of [...hazards.declarationFiles, ...rowCalls.declarationFiles]) {
    addDeclarationFile(site, file);
  }
  const varDecls = ownVarDeclarations(fn);
  return () => ({
    functionLocal: functionLocal.map((node) => table.register(node)),
    views: classifiers.map((classifier) => viewFacts(scope, classifier)),
    returns: ownReturns(fn).map(({ node, nested }) => ({ node: table.register(node), nested })),
    varDecls: varDecls.map((decl) => table.register(decl)),
    paramRedeclarations: paramRedeclarations(fn, binding, varDecls).map((node) =>
      table.register(node),
    ),
    hazards: hazards.points.map((node) => table.register(node)),
    spawnTargets: hazards.spawns.map(({ target, key }) => ({ node: table.register(target), key })),
    rowCalls: rowCalls.register(table),
    despawnCalls: rowCalls.despawnCalls,
    params: binding.params,
    firstParam: binding.firstParam,
    async: (fn.modifierFlags & ModifierFlags.Async) !== 0,
    generator: fn.asteriskToken !== undefined,
    ndebugBound,
    taggedTemplate: holdsTaggedTemplate(fn),
  });
}

/**
 * The declarations of a callback's body that take over a name its first parameter binds.
 *
 * A `var` starts with the parameter's value. A function declared by the body itself replaces the
 * parameter before the body runs, so no reference to an identifier view reads the view. A function
 * named like a pattern's binding is left out: the loop declares both, the function in the inner
 * block, and references resolve as they do at runtime.
 *
 * @param fn - The callback.
 * @param binding - What its parameters bind.
 * @param varDecls - The `var` declarations that belong to `fn`.
 * @returns The redeclarations, in source order.
 */
function paramRedeclarations(
  fn: InlineCallback,
  binding: Binding,
  varDecls: readonly VariableDeclaration[],
): Node[] {
  const { names, viewName } = binding;
  const functions =
    viewName !== undefined && isBlock(fn.body)
      ? fn.body.statements.filter(
          (node) => isFunctionDeclaration(node) && node.name?.text === viewName.text,
        )
      : [];
  return [
    ...varDecls.filter((decl) => boundNames(decl.name).some((name) => names.has(name))),
    ...functions,
  ].toSorted((a, b) => a.pos - b.pos);
}

/** Whether a node is a tagged template or holds one at any depth, nested functions included. */
function holdsTaggedTemplate(node: Node): boolean {
  return isTaggedTemplateExpression(node) || node.forEachChild(holdsTaggedTemplate) === true;
}

/**
 * The shapes a callback's view references are classified against. The components of a `query` stand
 * as one shape here, so that a key outside them is told apart from a slot. That shape says nothing
 * of any storage: it must not reach the hazard walk, which would accept a spawn for differing from
 * it, and no presence bit can be read off it.
 *
 * @param site - The site of the call passing the callback.
 * @param fn - The callback.
 * @param components - The components a `query` call's target pins; undefined when it pins none, and
 *   for an `each`.
 * @returns The shapes: empty for an `each` over an empty array literal, undefined when nothing
 *   resolved.
 */
function viewShapes(
  site: Site,
  fn: InlineCallback,
  components: readonly QueryComponent[] | undefined,
): readonly ArchShape[] | undefined {
  if (components !== undefined) return [{ required: components, optional: [] }];
  const resolved = site.shapes.length > 0 || (site.op === "each" && listsNoStorage(fn.parent));
  return resolved ? site.shapes : undefined;
}

/** Whether the first argument of a call is an array literal with no element, not even a spread. */
function listsNoStorage(call: Node): boolean {
  if (!isCallExpression(call)) return false;
  const [storages] = call.arguments;
  return storages !== undefined && listedStorages(storages).length === 0;
}

/** What a callback's parameters bind. */
interface Binding {
  /** Declared parameters, a `this` parameter left out. */
  readonly params: number;
  readonly firstParam: ParamForm;
  /** Every name the first parameter binds: the view's, or those of its pattern. */
  readonly names: ReadonlySet<string>;
  /** The first parameter, when it is an object pattern. */
  readonly param: ParameterDeclaration | undefined;
  /** The name of the first parameter, when it is a plain identifier: the view. */
  readonly viewName: Identifier | undefined;
  /** The object pattern of the first parameter, which destructures the view. */
  readonly pattern: ObjectBindingPattern | undefined;
  /** The symbol of `viewName`, resolving. */
  readonly view: Promise<CheckerSymbol | undefined> | undefined;
}

/**
 * What a callback's parameters bind: the view's name and symbol for an identifier, the pattern
 * for an object pattern, and for any other form only the names it declares.
 *
 * @param fn - The callback.
 * @param checker - Checker of the program holding `fn`.
 * @returns The binding, its view's symbol still resolving.
 */
function bindingOf(fn: InlineCallback, checker: Checker): Binding {
  const params = callbackParameters(fn);
  const [first] = params;
  const firstParam = first === undefined ? "none" : paramForm(first);
  const name = first?.name;
  const viewName =
    firstParam === "identifier" && name !== undefined && isIdentifier(name) ? name : undefined;
  const pattern =
    firstParam === "object-pattern" && name !== undefined && isObjectBindingPattern(name)
      ? name
      : undefined;
  return {
    params: params.length,
    firstParam,
    names: new Set(name === undefined ? [] : boundNames(name)),
    param: pattern === undefined ? undefined : first,
    viewName,
    pattern,
    view: viewName === undefined ? undefined : resolveSymbol(checker, viewName),
  };
}

function paramForm(param: ParameterDeclaration): ParamForm {
  if (param.dotDotDotToken !== undefined || param.initializer !== undefined) return "other";
  if (isIdentifier(param.name)) return "identifier";
  return isObjectBindingPattern(param.name) ? "object-pattern" : "other";
}

/**
 * Classifies the references a callback makes to its view and to aliases of the view's slots, once
 * per storage. The body is scanned first, then every checker query the classification needs is
 * issued together: the storages share the answers.
 *
 * @param scope - The callback's file and checker.
 * @param shapes - The shapes {@link viewShapes} gives the site; undefined when nothing resolved.
 * @param fn - The callback.
 * @param binding - What the callback's parameters bind.
 * @returns One classifier per shape, in order, holding the uses and escapes found: none for an empty
 *   list of storages, and a single one, against no shape, when nothing resolved.
 * @throws When a consulted declaration's source file is no longer available, or the compiler process
 *   has exited.
 */
async function classifyReferences(
  scope: CallbackScope,
  shapes: readonly ArchShape[] | undefined,
  fn: InlineCallback,
  binding: Binding,
): Promise<ViewClassifier[]> {
  const { checker } = scope;
  const { viewName, pattern, param } = binding;
  const scan = new ReferenceScan(scope);
  if (param !== undefined) scan.walk(param);
  scan.walk(fn.body);
  const binds = viewName !== undefined || pattern !== undefined;
  const candidates = binds ? aliasCandidates(fn) : [];
  const names = new Set(candidates.map(({ name }) => name.text));
  if (viewName !== undefined) names.add(viewName.text);
  const [view, symbols, declarations, globalUndefined, loops] = await Promise.all([
    binding.view,
    scan.symbols(names),
    declaredSymbols(checker, candidates),
    binds ? scan.globalUndefined() : new Set<Node>(),
    Promise.all(scan.deferred.map(async ({ loop }) => await loop)),
  ]);
  const { ownDeclarations } = scan;
  const resolved = { view, pattern, symbols, declarations, ownDeclarations, globalUndefined };
  const listed = shapes ?? [];
  return (shapes ?? [undefined]).map((shape) => {
    const classifier = new ViewClassifier({ ...resolved, storage: { shape, listed } });
    classifier.classifyParamPattern();
    for (const id of scan.evaluated) classifier.reference(id);
    scan.deferred.forEach(({ id }, i) => {
      classifier.nestedReference(id, loops[i]);
    });
    return classifier;
  });
}

/**
 * The hazard points of a callback, once its view's symbol resolves.
 *
 * @param scope - The callback's file and checker.
 * @param shapes - The site's resolved shapes.
 * @param fn - The callback.
 * @param view - The view's symbol, resolving; undefined when the callback binds no view symbol.
 * @returns The hazard points, the accepted spawns, and the declaration files consulted.
 * @throws When a consulted declaration's source file is no longer available, or the compiler process
 *   has exited.
 */
async function hazardsOf(
  scope: CallbackScope,
  shapes: readonly ArchShape[],
  fn: InlineCallback,
  view: Promise<CheckerSymbol | undefined> | undefined,
): Promise<Hazards> {
  const { checker, roots } = scope;
  return await hazardPoints({ checker, roots, shapes, view: await view }, fn);
}

async function declaredSymbols(
  checker: Checker,
  candidates: readonly AliasCandidate[],
): Promise<Map<CheckerSymbol, Node>> {
  const symbols = await Promise.all(
    candidates.map(async ({ name }) => await resolveSymbol(checker, name)),
  );
  const declarations = new Map<CheckerSymbol, Node>();
  candidates.forEach(({ decl }, i) => {
    const symbol = symbols[i];
    if (symbol !== undefined) declarations.set(symbol, decl);
  });
  return declarations;
}

function viewFacts(scope: CallbackScope, { uses, escapes }: ViewClassifier): ViewFacts {
  return {
    uses: uses.map(({ node, ...use }) => ({ ...use, node: scope.table.register(node) })),
    escapes: escapes
      .map((escape) => viewEscape(scope, escape))
      .toSorted((a, b) => a.pos.offset - b.pos.offset),
  };
}

function viewEscape({ table, file }: CallbackScope, escape: FoundEscape): ViewEscape {
  const pos = nodePosition(file, escape.node);
  const node = table.register(escape.node);
  if (escape.kind === "nested-loop") {
    return { pos, node, kind: escape.kind, loop: table.register(escape.loop) };
  }
  return { pos, node, kind: escape.kind };
}

/** An identifier in code that runs only when called, with the nested loop that holds it. */
interface DeferredReference {
  readonly id: Identifier;
  /**
   * The innermost iteration call whose inline callback holds the reference; undefined, or a
   * promise of undefined, when a function that is no such callback holds it.
   */
  readonly loop: Promise<CallExpression | undefined> | undefined;
}

/**
 * Collects, without querying the checker, the identifiers a callback's body can reference its view
 * through: those it evaluates, in walk order, and those in code that runs only when called. The
 * checker queries they need are then issued together. It also collects the variable declarations
 * the callback runs when it runs.
 */
class ReferenceScan {
  readonly evaluated: Identifier[] = [];
  readonly deferred: DeferredReference[] = [];
  readonly ownDeclarations = new Set<VariableDeclaration>();
  readonly #scope: CallbackScope;

  constructor(scope: CallbackScope) {
    this.#scope = scope;
  }

  /**
   * Collects the identifiers a node evaluates, and those of the code inside it that runs only
   * when called.
   *
   * @param node - The node to walk.
   */
  walk(node: Node): void {
    if (isIdentifier(node)) {
      if (!isNamePosition(node)) this.evaluated.push(node);
      return;
    }
    if (isVariableDeclaration(node)) this.ownDeclarations.add(node);
    if (isNestedFunction(node)) {
      this.#scanNested(
        node,
        once(async () => await this.#nestedLoop(node)),
      );
    } else {
      forEachDeferred(node, (part) => {
        this.#scanNested(part, undefined);
      });
    }
    forEachEvaluated(node, (child) => {
      this.walk(child);
    });
  }

  /**
   * The symbols of the collected identifiers that spell one of a set of names: only those can
   * refer to a binding of that name.
   *
   * @param names - The names of the view and of the declarations that can alias a slot.
   * @returns Each such identifier's symbol.
   * @throws When the compiler process has exited.
   */
  async symbols(names: ReadonlySet<string>): Promise<Map<Node, CheckerSymbol | undefined>> {
    const ids = [...this.evaluated, ...this.deferred.map(({ id }) => id)].filter(({ text }) =>
      names.has(text),
    );
    const symbols = await Promise.all(
      ids.map(async (id) => await resolveSymbol(this.#scope.checker, id)),
    );
    return new Map(ids.map((id, i) => [id, symbols[i]]));
  }

  /**
   * The evaluated identifiers that read the global `undefined`.
   *
   * @returns The identifiers.
   * @throws When the compiler process has exited.
   */
  async globalUndefined(): Promise<Set<Node>> {
    const ids = this.evaluated.filter(({ text }) => text === "undefined");
    const global = await Promise.all(
      ids.map(async (id) => await isGlobalValue(this.#scope.checker, id, "undefined")),
    );
    return new Set(ids.filter((_, i) => global[i] === true));
  }

  /**
   * Collects every identifier in a node's subtree as a deferred reference. Inside an iteration
   * call's inline callback, a further function is what its own position makes it.
   *
   * A function's loop is looked up only once a reference inside it is collected: `deferred` holds
   * every lookup started, so each one is awaited, and none rejects unhandled.
   *
   * @param node - The node to scan.
   * @param loop - Looks up the innermost iteration call whose inline callback holds `node`;
   *   undefined when a function that is no such callback holds it.
   */
  #scanNested(node: Node, loop: LoopLookup | undefined): void {
    if (isTypeOnly(node)) return;
    if (isIdentifier(node)) {
      if (!isNamePosition(node)) this.deferred.push({ id: node, loop: loop?.() });
      return;
    }
    node.forEachChild((child) => {
      const inner =
        loop !== undefined && isFunctionLikeDeclaration(child)
          ? once(async () => await innerLoop(loop(), this.#nestedLoop(child)))
          : loop;
      this.#scanNested(child, inner);
    });
  }

  /**
   * The iteration call a function is written inline as the callback of.
   *
   * @param fn - The function.
   * @returns The call, or undefined when `fn` is any other function.
   * @throws When a declaration's source file is no longer available, or the compiler process has
   *   exited.
   */
  async #nestedLoop(fn: Node): Promise<CallExpression | undefined> {
    const call = fn.parent;
    if (!isCallExpression(call)) return undefined;
    const recognized = await recognize(this.#scope.checker, this.#scope.roots, call);
    return recognized !== undefined && inlineCallback(call, recognized.op) === fn
      ? call
      : undefined;
  }
}

/** Looks up the innermost iteration call whose inline callback holds a node, once. */
type LoopLookup = () => Promise<CallExpression | undefined>;

/**
 * A lookup that starts on its first call and hands every later call the same promise.
 *
 * @param start - Starts the lookup.
 * @returns The memoized lookup.
 */
function once(start: LoopLookup): LoopLookup {
  let started: Promise<CallExpression | undefined> | undefined;
  return async () => await (started ??= start());
}

async function innerLoop(
  outer: Promise<CallExpression | undefined>,
  inner: Promise<CallExpression | undefined>,
): Promise<CallExpression | undefined> {
  const [held, own] = await Promise.all([outer, inner]);
  return held === undefined ? undefined : own;
}

/** A declaration that can alias a slot, with the identifier it binds. */
interface AliasCandidate {
  readonly decl: Node;
  readonly name: Identifier;
}

/**
 * The declarations in a callback that can alias a slot of its view: each variable declaration and
 * object-pattern property binding an identifier.
 *
 * @param fn - The callback.
 * @returns The declarations in source order.
 */
function aliasCandidates(fn: InlineCallback): AliasCandidate[] {
  const candidates: AliasCandidate[] = [];
  const visit = (node: Node): void => {
    if (isTypeOnly(node)) return;
    const declares =
      (isVariableDeclaration(node) && node.initializer !== undefined) ||
      (isBindingElement(node) && isObjectBindingPattern(node.parent));
    if (declares && node.name !== undefined && isIdentifier(node.name)) {
      candidates.push({ decl: node, name: node.name });
    }
    node.forEachChild(visit);
  };
  fn.forEachChild(visit);
  return candidates;
}
