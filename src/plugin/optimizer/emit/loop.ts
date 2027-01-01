/**
 * The block that replaces one inlined `each` or `query` call: its guards, what selects its rows, and
 * its row loops with the callback's body lowered into them.
 *
 * It builds through the factory from the file's nodes, the node table, and the plan, and never
 * queries the checker.
 */

import {
  type Block,
  type CallExpression,
  type Expression,
  type Node,
  type NodeArray,
  NodeFlags,
  type Statement,
  SyntaxKind,
} from "typescript/ast";
import {
  createBlock,
  createExpressionStatement,
  createForStatement,
  createIdentifier,
  createIfStatement,
  createPostfixUnaryExpression,
  createVariableDeclarationList,
} from "typescript/ast/factory";
import {
  isArrowFunction,
  isBlock,
  isExpression,
  isVariableDeclarationList,
} from "typescript/ast/is";
import { visitEachChild, visitNode } from "typescript/ast/visitor";

import { shapeKey, type SpawnTarget, type ViewFacts, type ViewUse } from "../facts.js";
import { type NodeTable, tableNode } from "../nodes.js";
import type { EachInlining, EachPass, Inlining, QueryInlining } from "../plan.js";
import {
  callbackParameters,
  type InlineCallback,
  isInlineCallback,
  listedStorages,
} from "../syntax.js";
import type { Rule } from "./catalog.js";
import {
  assignTo,
  binary,
  commaList,
  constStatement,
  constStatements,
  debugGate,
  debugGated,
  declaration,
  letStatement,
  member,
  namespaceCall,
  numeric,
  string,
  type Visit,
} from "./expressions.js";
import {
  evaluateElements,
  FilterPass,
  NO_FILTER,
  type RowFilter,
  type RowSelection,
} from "./filter.js";
import { Lowering } from "./lowering.js";
import type { NameGenerator } from "./names.js";
import { type Presence, ShapePresence, StoragePresence } from "./presence.js";
import { QueryPass } from "./query.js";
import { RowCalls } from "./row-calls.js";
import { evaluateFilter, RuntimeFilterPass } from "./runtime-filter.js";
import { expressionStatement, Transplant } from "./transplant.js";

/** The base name of each local every loop adds: the storage, its row count, and the row index. */
const LOOP_LOCALS = { storage: "storage", count: "n", row: "i" } as const;

/** What a loop's shape guards are built from. */
interface GuardParts {
  /** The name of the preamble's namespace import of the internal entry. */
  readonly namespace: string;
  /** The runtime's `DEBUG` initializer, which a guard copies as its gate. */
  readonly debug: Expression;
}

/** What a {@link Loop} builds from, and where it records its names and rules. */
interface LoopParts {
  readonly table: NodeTable;
  readonly inlining: Inlining;
  readonly names: NameGenerator;
  readonly applied: Set<Rule>;
  readonly guard: GuardParts;
}

/** What rewrites the nodes of a loop's row body. */
interface RowRewrites {
  readonly lowering: Lowering;
  readonly transplant: Transplant;
  /** The rewrites of the calls on the current entity that act on the row index; none in a query. */
  readonly rowCalls: RowCalls | undefined;
  /** The shape key each spawn target the loop guards claims, by the target's node. */
  readonly spawnTargets: ReadonlyMap<Node, string>;
}

/** The call a loop replaces, and its callback. */
interface LoopCall {
  readonly call: CallExpression;
  readonly callback: InlineCallback;
}

/** What the loops of one storage take from the call, whatever selects their rows. */
interface StorageLoop extends LoopCall {
  /** The view uses of the callback, classified against the storage. */
  readonly uses: readonly ViewUse[];
  /** The name of the storage's local. */
  readonly storage: string;
  /** The spawn targets the loop guards; none in a query. */
  readonly spawnTargets: readonly SpawnTarget[];
}

/** What the row part of a loop is built from. */
interface RowPass extends StorageLoop {
  /** How the loop reads the components of its storage. */
  readonly presence: Presence;
  /** The parts deciding which rows are visited. */
  readonly selection: RowSelection;
  /** The pass of an `each`, whose row calls are rewritten; `undefined` in a query. */
  readonly each: EachPass | undefined;
}

/** The filter argument of an `each`, as the passes over its storages share it. */
interface SharedFilter {
  /** The statements evaluating the filter once, after the storages and ahead of every pass. */
  readonly statements: Statement[];
  /**
   * The parts the filter adds to one pass.
   *
   * @param pass - The planned pass.
   * @returns The parts, or {@link NO_FILTER} for a call without a filter argument.
   * @throws Error when the call's filter is literal and the pass carries no fold of it.
   */
  readonly passOf: (pass: EachPass) => RowFilter;
}

/**
 * Each storage an `each` iterates, with the pass planned for it.
 *
 * @param argument - The first argument of the call.
 * @param inlining - The planned inlining.
 * @returns The storages, in the order the call evaluates and iterates them.
 * @throws Error when the plan does not have one pass per storage.
 */
function storagePasses(
  argument: Expression,
  { arrayLiteral, passes }: EachInlining,
): { value: Expression; pass: EachPass }[] {
  const values = arrayLiteral ? listedStorages(argument) : [argument];
  if (values.length !== passes.length) {
    throw new Error("emit: the plan does not have one pass per storage of the call");
  }
  return values.flatMap((value, index) => {
    const pass = passes[index];
    return pass === undefined ? [] : [{ value, pass }];
  });
}

/**
 * The view uses a pass lowers. A pass built without them would leave the callback's parameter in
 * the loop's body, where nothing declares it.
 *
 * @param views - The callback's view facts, one entry per pass.
 * @param index - The position of the pass.
 * @returns The uses in the entry of that pass.
 * @throws Error when the pass has no entry.
 */
function viewUses(views: readonly ViewFacts[], index: number): readonly ViewUse[] {
  const view = views[index];
  if (view === undefined) {
    throw new Error(`emit: the callback has no view facts for pass ${index} of the call`);
  }
  return view.uses;
}

/**
 * The row loop, from the last row to the first.
 *
 * @param n - The name of the row count local.
 * @param i - The name of the row index.
 * @param body - The statements run for a visited row.
 * @param rowTest - The test a row must pass to be visited, or `undefined` to visit every row.
 * @returns `for (let i = n - 1; i >= 0; i--) { body }`, the body under `if (rowTest)` when given.
 */
function rowsFromLast(
  n: string,
  i: string,
  body: Statement[],
  rowTest: Expression | undefined,
): Statement {
  return createForStatement(
    createVariableDeclarationList(
      [declaration(i, binary(createIdentifier(n), SyntaxKind.MinusToken, numeric("1")))],
      NodeFlags.Let,
    ),
    binary(createIdentifier(i), SyntaxKind.GreaterThanEqualsToken, numeric("0")),
    createPostfixUnaryExpression(createIdentifier(i), SyntaxKind.MinusMinusToken),
    createBlock(
      rowTest === undefined ? body : [createIfStatement(rowTest, createBlock(body, true))],
      true,
    ),
  );
}

/** Builds the block that replaces one `each` or `query` call. */
export class Loop {
  readonly #table: NodeTable;
  readonly #inlining: Inlining;
  readonly #names: NameGenerator;
  readonly #applied: Set<Rule>;
  readonly #guard: GuardParts;
  readonly #sites: string[] = [];

  /**
   * @param parts - The planned inlining, the node table it reads, and where the loop records its
   *   names and rules.
   */
  constructor({ table, inlining, names, applied, guard }: LoopParts) {
    this.#table = table;
    this.#inlining = inlining;
    this.#names = names;
    this.#applied = applied;
    this.#guard = guard;
  }

  /**
   * The file-level slots of the call site, once {@link Loop.build} has run: one per pass of an
   * `each` that caches the matcher its literal filter folds to or its filter's resolution at
   * runtime, and one for a `query`, which caches its hoistable target.
   */
  get sites(): readonly string[] {
    return this.#sites;
  }

  /**
   * Builds the block replacing `call`.
   *
   * @param call - The inlined call.
   * @param views - The view facts of its callback: one entry per storage an `each` iterates, and
   *   one for a `query`.
   * @returns The block.
   * @throws Error when the call lacks an argument or an inline callback, or a use, return, row call,
   *   spawn target, `var` declaration, filter element, or filter resolved at runtime is not in the
   *   node table or has no lowering, or an alias binds no name or has no slot expression, or the
   *   storage's shape lacks a field a use names, or a `var` pattern or loop head cannot become an
   *   assignment, or a filter resolved at runtime has its matcher read before it is resolved, or the
   *   plan names no column for a planned call's field, or a planned call has no storage, world, or
   *   entity argument, or a query's callback uses a component its target does not name, or the plan
   *   of an `each` does not have one pass per storage or has a pass that carries no fold of the
   *   call's literal filter, or `views` lacks the entry of a storage an `each` iterates or the one
   *   of a `query`.
   */
  build(call: CallExpression, views: readonly ViewFacts[]): Block {
    const callback = call.arguments.at(-1);
    if (callback === undefined || !isInlineCallback(callback)) {
      throw new Error("emit: the call has no storage or no inline callback");
    }
    const parts = { call, callback };
    return this.#inlining.op === "query"
      ? this.#queryBlock(this.#inlining, parts, viewUses(views, 0))
      : this.#eachBlock(this.#inlining, parts, views);
  }

  /**
   * Builds the block replacing an `each`, mirroring `each`, `eachStorage`, and `eachStorageMatched`
   * (`src/ecstatic/entity/each.ts`).
   *
   * Every storage is evaluated once, in list order, then the filter once: a literal filter's
   * elements in source order, and any other filter into a temp, checked as the runtime checks its
   * arguments. The passes follow in list order, each guarding its storage and resolving the filter
   * against it only once the rows of the earlier ones have run.
   *
   * @param inlining - The planned inlining.
   * @param parts - The call and its callback.
   * @param views - The callback's view facts, one entry per storage.
   * @returns The block, which for an empty list holds the evaluation of the filter alone.
   * @throws Error when `views` has fewer entries than the inlining has passes, and otherwise as
   *   {@link Loop.build} does.
   */
  #eachBlock(inlining: EachInlining, parts: LoopCall, views: readonly ViewFacts[]): Block {
    const [argument] = parts.call.arguments;
    if (argument === undefined || argument === parts.callback) {
      throw new Error("emit: the call has no storage or no inline callback");
    }
    if (inlining.arrayLiteral) this.#applied.add("storage-list");
    const { spawnTargets } = inlining;
    const listed = storagePasses(argument, inlining).map(({ value, pass }, index) => {
      const storage = this.#names.local(LOOP_LOCALS.storage);
      const loop = { ...parts, uses: viewUses(views, index), storage, spawnTargets };
      return { value, pass, loop };
    });
    const storages = listed.map(({ value, loop }) => declaration(loop.storage, value));
    const { statements, passOf } = this.#sharedFilter(inlining);
    const loops = listed.flatMap(({ pass, loop }) => this.#storageLoops(pass, passOf(pass), loop));
    return createBlock([...constStatements(storages), ...statements, ...loops], true);
  }

  /**
   * Builds the guards and the row loops of one storage of an `each`.
   *
   * @param pass - The planned pass over the storage.
   * @param filter - The parts the call's filter adds.
   * @param loop - The call, its callback and view uses, the storage local, and the spawn targets.
   * @returns The statements. A filter that folds to a matcher reads it before the row count is read
   *   once, and rows run from the last to the first, each visited when the matcher flags it when
   *   the loop reaches it. A filter that folds to a skip leaves no loop. A filter resolved at
   *   runtime runs the row count and the loops only when it resolves to a matcher: the unfiltered
   *   row loop for a matcher whose masks are 0, else the filtered one.
   * @throws Error as {@link Loop.build} does.
   */
  #storageLoops(pass: EachPass, filter: RowFilter, loop: StorageLoop): Statement[] {
    const { storage } = loop;
    const guards = [
      createExpressionStatement(this.#shapeGuard(createIdentifier(storage), shapeKey(pass.shape))),
      ...filter.guard(storage),
    ];
    if (filter.skips) return guards;
    const matcher = filter.matcher(storage);
    if (filter.site !== undefined) this.#sites.push(filter.site);
    const presence = new ShapePresence(pass.shape, storage);
    const counted = this.#rowPass({ ...loop, presence, selection: filter, each: pass });
    return [...guards, ...matcher, ...filter.gated(counted)];
  }

  /**
   * Builds the block replacing a `query`, mirroring `query` (`src/ecstatic/query-sources.ts`).
   *
   * @param inlining - The planned inlining.
   * @param parts - The call and its callback.
   * @param uses - The view uses of the callback.
   * @returns The block, which resolves the target once and runs the row loops of each storage in
   *   the order the resolution lists them.
   * @throws Error as {@link Loop.build} does.
   */
  #queryBlock(inlining: QueryInlining, parts: LoopCall, uses: readonly ViewUse[]): Block {
    const [world, target] = parts.call.arguments;
    if (world === undefined || target === undefined || target === parts.callback) {
      throw new Error("emit: the call has no world or no target");
    }
    const names = this.#names;
    const applied = this.#applied;
    const storage = names.local(LOOP_LOCALS.storage);
    const pass = new QueryPass({ ...this.#guard, inlining, uses, storage, names, applied });
    this.#sites.push(pass.site);
    const { components } = inlining;
    const presence = new StoragePresence({ components, storage, names, applied });
    const opening = pass.resolve(world, target);
    const rows = this.#rowPass({
      ...parts,
      uses,
      storage,
      spawnTargets: [],
      presence,
      selection: pass,
      each: undefined,
    });
    return createBlock([...opening, pass.storageLoop(rows)], true);
  }

  /**
   * Builds the row count and the row loops of one storage.
   *
   * @param pass - The call, its callback and view uses, the storage local, how its components are
   *   read, and what selects its rows.
   * @returns The row count, read once, and the row loops when it is positive. Rows selected by a
   *   matcher resolved at runtime take two loops, each with its own copy of the body.
   * @throws Error when a use, return, row call, or spawn target is not in the node table or has no
   *   lowering, or a filter resolved at runtime has its matcher read before it is resolved, or the
   *   plan names no column for a planned call's field, or a planned call has no storage, world, or
   *   entity argument.
   */
  #rowPass(pass: RowPass): Statement[] {
    const { call, callback, uses, storage, presence, selection, each } = pass;
    const n = this.#names.local(LOOP_LOCALS.count);
    const i = this.#names.local(LOOP_LOCALS.row);
    const { mode } = this.#inlining;
    this.#applied.add(mode === "hoisted" ? "mode-hoisted" : "mode-realloc-safe");
    const { namespace, debug } = this.#guard;
    const table = this.#table;
    const lowering = new Lowering({
      presence,
      mode,
      names: this.#names,
      applied: this.#applied,
      storage,
      row: i,
      debug,
    });
    for (const use of uses) lowering.collect(table, use);
    const transplant = new Transplant({
      table,
      inlining: this.#inlining,
      call,
      body: callback.body,
      names: this.#names,
      applied: this.#applied,
    });
    this.#noteCallback(callback);
    const rowCalls =
      each === undefined
        ? undefined
        : new RowCalls({
            table,
            planned: each.rowCalls ?? [],
            lowering,
            shape: each.shape,
            namespace,
          });
    const spawnTargets = this.#spawnTargets(pass.spawnTargets);
    const rewrites = { lowering, transplant, rowCalls, spawnTargets };
    const rowLoop = (rowTest: Expression | undefined): Statement =>
      transplant.labeled(rowsFromLast(n, i, this.#rowBody(callback, rewrites), rowTest));
    const loops = selection.loops(i, rowLoop);
    // The hoists take names of their own, so they come before the names are compared.
    const hoists = lowering.hoists();
    transplant.noteOuterReferences(call, callback, this.#names.bases);
    return [
      constStatement([declaration(n, member(createIdentifier(storage), "n"))]),
      createIfStatement(
        binary(createIdentifier(n), SyntaxKind.GreaterThanToken, numeric("0")),
        createBlock([...hoists, ...loops], true),
      ),
    ];
  }

  /**
   * Evaluates the filter argument of an `each`, for the passes over its storages to share.
   *
   * @param inlining - The planned inlining.
   * @returns The statements evaluating the filter, and what it adds to each pass.
   * @throws Error when an element of a literal filter, or a filter resolved at runtime, is not in
   *   the node table or is no expression.
   */
  #sharedFilter({ filter: argument, mode }: EachInlining): SharedFilter {
    if (argument === undefined) return { statements: [], passOf: () => NO_FILTER };
    const { namespace, debug } = this.#guard;
    const names = this.#names;
    const parts = { mode, names, applied: this.#applied, namespace };
    const evaluation = { table: this.#table, names, namespace };
    if (argument.kind === "runtime") {
      const { statements, filterLocal } = evaluateFilter(argument, evaluation);
      return {
        statements,
        passOf: () => new RuntimeFilterPass({ ...parts, filter: argument, filterLocal }),
      };
    }
    const { statements, locals } = evaluateElements(argument.elements, evaluation);
    const passOf = ({ filter }: EachPass): RowFilter => {
      if (filter === undefined) throw new Error("emit: a pass lacks the call's filter");
      return new FilterPass({ ...parts, filter, locals, debug });
    };
    return { statements, passOf };
  }

  /**
   * A shape guard: a pass's runs once per call, before any of its rows, and a spawn target's each
   * time the spawn is reached. Its gate is a parenthesized copy of the runtime's `DEBUG`
   * initializer, which reads no binding of the file, so the guard runs even before the module's
   * body has.
   *
   * @param storage - The storage checked, an expression without side effects.
   * @param key - The shape key the storage must match.
   * @returns `(<DEBUG initializer>) && <namespace>.assertShape(storage, "<key>")`, through the
   *   file's namespace import.
   */
  #shapeGuard(storage: Expression, key: string): Expression {
    const { namespace, debug } = this.#guard;
    return debugGated(
      debugGate(debug),
      namespaceCall(namespace, "assertShape", [storage, string(key)]),
    );
  }

  /**
   * A spawn target checked against the shape its type claims before the spawn runs. A hoisted loop
   * holds the iterated storage's arrays across rows, so a target that is that storage under a cast
   * would grow it and leave the loop writing to replaced arrays. The target is evaluated once, in
   * place, into a temp, so stripping the guard under `NDEBUG` leaves its evaluation as written.
   *
   * @param target - The lowered target.
   * @param key - The shape key the target's type claims.
   * @param lowering - The loop's lowering, which declares the temp.
   * @returns `(<temp> = target, <guard of temp>, <temp>)`.
   */
  #guardedSpawnTarget(target: Expression, key: string, lowering: Lowering): Expression {
    const held = lowering.temp("target");
    return commaList(
      assignTo(createIdentifier(held), target),
      this.#shapeGuard(createIdentifier(held), key),
      createIdentifier(held),
    );
  }

  /**
   * The spawn targets the loop guards, by node.
   *
   * @param targets - The planned targets.
   * @returns The shape key each target's type claims, keyed by the target's node.
   * @throws Error when a target is not in the node table or is no expression.
   */
  #spawnTargets(targets: readonly SpawnTarget[]): ReadonlyMap<Node, string> {
    return new Map(
      targets.map(({ node, key }) => [
        tableNode(this.#table, node, "spawn target", isExpression),
        key,
      ]),
    );
  }

  /**
   * Records the rules of a callback's form: an arrow or a function expression, with no parameter
   * or an annotated one, and an expression body.
   *
   * @param callback - The inlined call's callback.
   */
  #noteCallback(callback: InlineCallback): void {
    this.#applied.add(isArrowFunction(callback) ? "callback-arrow" : "callback-function");
    const [parameter] = callbackParameters(callback);
    if (parameter === undefined) this.#applied.add("callback-without-parameter");
    else if (parameter.type !== undefined) this.#applied.add("callback-typed-parameter");
    if (!isBlock(callback.body)) this.#applied.add("expression-body");
  }

  /**
   * The body of `callback`, run once per row.
   *
   * @param callback - The inlined call's callback.
   * @param rewrites - The loop's lowerings of the callback's view uses; its rewrite of the
   *   callback's returns, `var` declarations, and clashing labels; its rewrites of the planned calls
   *   on the current entity; and the shape key each spawn target to guard claims, by node.
   * @returns The body's statements, with every view use lowered, every planned call on the current
   *   entity acting on the row, every spawn target guarded, and its own returns, `var` declarations,
   *   and clashing labels transplanted, after the `let` that binds its `var` names afresh. A
   *   parameter pattern binds with `let` ahead of the body, which then runs in a block of its own,
   *   so the bindings stay assignable as parameters are, and their defaults see the enclosing scope
   *   but not the names the body declares. A parameter pattern that declares nothing adds neither.
   * @throws Error when a use or an operand of a planned call is not in the node table or has no
   *   lowering, the plan names no column for a planned call's field, or a planned call has no
   *   storage, world, or entity argument.
   */
  #rowBody(callback: InlineCallback, rewrites: RowRewrites): Statement[] {
    const { lowering, transplant, rowCalls, spawnTargets } = rewrites;
    const rewrite = (node: Node): Node => {
      transplant.noteBodyRule(node, callback);
      const use = lowering.useOf(node);
      if (use !== undefined) return lowering.lower(node, use, visit);
      const rowCall = rowCalls?.lower(node, visit);
      if (rowCall !== undefined) return rowCall;
      const list = isVariableDeclarationList(node)
        ? lowering.declarationList(node, visit)
        : undefined;
      return transplant.withoutEmptyList(
        list ?? transplant.visit(node, visit) ?? visitChildren(node, visit),
      );
    };
    const visit: Visit = (node) => {
      const key = spawnTargets.get(node);
      if (key === undefined) return rewrite(node);
      return this.#guardedSpawnTarget(visitNode(node, rewrite, isExpression), key, lowering);
    };
    const [parameter] = callbackParameters(callback);
    const parameters =
      parameter === undefined ? undefined : lowering.parameterBindings(parameter, visit);
    const { body } = callback;
    let statements: Statement[];
    if (isBlock(body)) {
      statements = transplant.statements(body.statements, visit);
      const bindings = transplant.bindings(body.statements);
      if (bindings !== undefined) statements.unshift(bindings);
    } else {
      statements = [expressionStatement(visitNode(body, visit, isExpression))];
    }
    if (parameters === undefined || parameters.length === 0) return statements;
    return [letStatement(parameters), createBlock(statements, true)];
  }
}

/**
 * Visits the children of `node`, keeping every list the visit rebuilds as free of a trailing
 * comma as the source list was.
 *
 * The printer reads a list's trailing comma from positions: the list ends past its last element.
 * The tree it prints carries a factory node's position as 0, so a rebuilt list whose last element
 * the visit replaced would read as ending past it, and print a comma the source never had. Such a
 * list is given the synthesized end -1, which reaches the printer as 0 as well. A source list with
 * a trailing comma keeps its end, and prints its comma whether or not its last element was
 * replaced.
 *
 * @param node - The node whose children to visit.
 * @param visit - Visits each child.
 * @returns `node` when the visit changed no child, else the updated node.
 */
function visitChildren(node: Node, visit: Visit): Node {
  const updated = visitEachChild(node, visit);
  if (updated === node) return updated;
  const before = childLists(node);
  const after = childLists(updated);
  for (const [index, list] of after.entries()) {
    const source = before[index];
    if (list !== source && source?.hasTrailingComma !== true) {
      // The visit built `list` afresh, so moving its end moves no position of the source tree.
      Object.assign(list, { end: -1 });
    }
  }
  return updated;
}

/**
 * The child lists of `node`, in the order its children are visited.
 *
 * @param node - The node whose lists to collect.
 * @returns The lists.
 */
function childLists(node: Node): NodeArray<Node>[] {
  const lists: NodeArray<Node>[] = [];
  node.forEachChild(
    () => undefined,
    (nodes) => {
      lists.push(nodes);
      return undefined;
    },
  );
  return lists;
}
