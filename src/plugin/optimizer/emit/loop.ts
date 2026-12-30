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
import { visitNode } from "typescript/ast/visitor";

import { shapeKey, type SpawnTarget, type ViewUse } from "../facts.js";
import { type NodeTable, tableNode } from "../nodes.js";
import type { EachInlining, EachPass, Inlining, QueryInlining } from "../plan.js";
import { callbackParameters, type InlineCallback, isInlineCallback } from "../syntax.js";
import type { Rule } from "./catalog.js";
import {
  assignTo,
  binary,
  commaList,
  constStatement,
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
import { FilterPass, NO_FILTER, type RowFilter, type RowSelection } from "./filter.js";
import { Lowering } from "./lowering.js";
import type { NameGenerator } from "./names.js";
import { type Presence, ShapePresence, StoragePresence } from "./presence.js";
import { QueryPass } from "./query.js";
import { RowCalls } from "./row-calls.js";
import { RuntimeFilterPass } from "./runtime-filter.js";
import { expressionStatement, Transplant } from "./transplant.js";
import { visitChildren } from "./visit.js";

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

/** The call a loop replaces, its callback, and the callback's view uses. */
interface LoopCall {
  readonly call: CallExpression;
  readonly callback: InlineCallback;
  readonly uses: readonly ViewUse[];
}

/** What the row part of a loop is built from. */
interface RowPass extends LoopCall {
  /** The name of the loop's storage local. */
  readonly storage: string;
  /** How the loop reads the components of its storage. */
  readonly presence: Presence;
  /** The parts deciding which rows are visited. */
  readonly selection: RowSelection;
  /** The pass of an `each`, whose row calls are rewritten; `undefined` in a query. */
  readonly each: EachPass | undefined;
  /** The spawn targets the loop guards; none in a query. */
  readonly spawnTargets: readonly SpawnTarget[];
}

/**
 * The one pass of an `each` over a single storage.
 *
 * @param inlining - The planned inlining.
 * @returns Its pass.
 * @throws Error when the inlining lists its storages in an array literal, or has no pass.
 */
function solePass({ arrayLiteral, passes }: EachInlining): EachPass {
  const [pass] = passes;
  if (arrayLiteral || pass === undefined) {
    throw new Error("emit: the call does not iterate a single storage");
  }
  return pass;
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
  #site: string | undefined;

  constructor({ table, inlining, names, applied, guard }: LoopParts) {
    this.#table = table;
    this.#inlining = inlining;
    this.#names = names;
    this.#applied = applied;
    this.#guard = guard;
  }

  /**
   * The file-level slot of the loop, once {@link Loop.build} has built a loop with one: it caches
   * the matcher a literal `each` filter folds to, the resolution of a filter at runtime, or the
   * hoistable target of a `query`.
   */
  get site(): string | undefined {
    return this.#site;
  }

  /**
   * Builds the block replacing `call`.
   *
   * @param call - The inlined call.
   * @param uses - The view uses of its callback.
   * @returns The block.
   * @throws Error when the call lacks an argument or an inline callback, or a use, return, row call,
   *   spawn target, filter element, or filter resolved at runtime is not in the node table or has no
   *   lowering, or a filter resolved at runtime has its matcher read before it is resolved, or the
   *   plan names no column for a planned call's field, or a planned call has no storage, world, or
   *   entity argument, or a query's callback uses a component its target does not name, or an `each`
   *   lists its storages in an array literal.
   */
  build(call: CallExpression, uses: readonly ViewUse[]): Block {
    const callback = call.arguments.at(-1);
    if (callback === undefined || !isInlineCallback(callback)) {
      throw new Error("emit: the call has no storage or no inline callback");
    }
    const parts = { call, callback, uses };
    return this.#inlining.op === "query"
      ? this.#queryBlock(this.#inlining, parts)
      : this.#eachBlock(this.#inlining, parts);
  }

  /**
   * Builds the block replacing an `each`, mirroring `eachStorage` and `eachStorageMatched`
   * (`src/ecstatic/entity/each.ts`).
   *
   * The storage is evaluated once, then a literal filter's elements in source order, before the
   * guards. A filter resolved at runtime is evaluated once into a temp and checked as the runtime
   * checks its arguments, then resolved through the slot on every call.
   *
   * @param inlining - The planned inlining.
   * @param parts - The call, its callback, and the callback's view uses.
   * @returns The block. A filter that folds to a matcher reads it before the row count is read once,
   *   and rows run from the last to the first, each visited when the matcher flags it when the loop
   *   reaches it. A filter that folds to a skip leaves no loop. A filter resolved at runtime runs
   *   the row count and the loops only when it resolves to a matcher: the unfiltered row loop for a
   *   matcher whose masks are 0, else the filtered one.
   * @throws Error as {@link Loop.build} does.
   */
  #eachBlock(inlining: EachInlining, parts: LoopCall): Block {
    const [storageArgument] = parts.call.arguments;
    if (storageArgument === undefined || storageArgument === parts.callback) {
      throw new Error("emit: the call has no storage or no inline callback");
    }
    const pass = solePass(inlining);
    const storage = this.#names.local(LOOP_LOCALS.storage);
    const filter = this.#filterPass(pass);
    const key = shapeKey(pass.shape);
    const prologue = [
      constStatement([declaration(storage, storageArgument)]),
      ...filter.temps(),
      createExpressionStatement(this.#shapeGuard(createIdentifier(storage), key)),
      ...filter.guard(storage),
    ];
    if (filter.skips) return createBlock(prologue, true);
    const matcher = filter.matcher(storage);
    this.#site = filter.site;
    const presence = new ShapePresence(pass.shape, storage);
    const counted = this.#rowPass({
      ...parts,
      storage,
      presence,
      selection: filter,
      each: pass,
      spawnTargets: inlining.spawnTargets,
    });
    return createBlock([...prologue, ...matcher, ...filter.gated(counted)], true);
  }

  /**
   * Builds the block replacing a `query`, mirroring `query` (`src/ecstatic/query.ts`).
   *
   * @param inlining - The planned inlining.
   * @param parts - The call, its callback, and the callback's view uses.
   * @returns The block, which resolves the target once and runs the row loops of each storage in
   *   the order the resolution lists them.
   * @throws Error as {@link Loop.build} does.
   */
  #queryBlock(inlining: QueryInlining, parts: LoopCall): Block {
    const [world, target] = parts.call.arguments;
    if (world === undefined || target === undefined || target === parts.callback) {
      throw new Error("emit: the call has no world or no target");
    }
    const { uses } = parts;
    const names = this.#names;
    const applied = this.#applied;
    const storage = names.local(LOOP_LOCALS.storage);
    const pass = new QueryPass({ ...this.#guard, inlining, uses, storage, names, applied });
    this.#site = pass.site;
    const { components } = inlining;
    const presence = new StoragePresence({ components, storage, names, applied });
    const opening = pass.resolve(world, target);
    const rows = this.#rowPass({
      ...parts,
      storage,
      presence,
      selection: pass,
      each: undefined,
      spawnTargets: [],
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
   * The parts the filter argument of an `each` adds.
   *
   * @param pass - The planned pass.
   * @returns The pass of a literal filter or of one resolved at runtime, or {@link NO_FILTER} for a
   *   call without a filter argument.
   * @throws Error when an element of a literal filter, or a filter resolved at runtime, is not in
   *   the node table or is no expression.
   */
  #filterPass({ filter }: EachPass): RowFilter {
    if (filter === undefined) return NO_FILTER;
    const { namespace, debug } = this.#guard;
    const parts = {
      table: this.#table,
      mode: this.#inlining.mode,
      names: this.#names,
      applied: this.#applied,
      namespace,
    };
    if (filter.kind === "runtime") return new RuntimeFilterPass({ ...parts, filter });
    return new FilterPass({ ...parts, filter, debug });
  }

  /**
   * A shape guard: the loop's runs once per call, before any row, and a spawn target's each time
   * the spawn is reached. Its gate is a parenthesized copy of the runtime's `DEBUG` initializer,
   * which reads no binding of the file, so the guard runs even before the module's body has.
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
