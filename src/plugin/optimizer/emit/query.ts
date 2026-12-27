/**
 * The storage loop of an inlined `query`, mirroring `query` (`src/ecstatic/query.ts`): the runtime
 * resolves which storages the target matches and with which matcher, and each storage runs the row
 * loops of `eachStorageMatched` (`src/ecstatic/entity/each.ts`).
 *
 * The runtime caches a resolution by the identity of the target, so a literal whose value never
 * changes is built once, in a slot of its call site: an uninitialized file-level `var` the call site
 * fills with `??=`, which a call that runs before its module's body fills too. Its elements are
 * then evaluated where the call evaluates them.
 */

import { type Expression, NodeFlags, type Statement, SyntaxKind } from "typescript/ast";
import {
  createBlock,
  createExpressionStatement,
  createForStatement,
  createIdentifier,
  createPostfixUnaryExpression,
  createVariableDeclarationList,
} from "typescript/ast/factory";

import { componentKey, type TargetForm, type ViewUse } from "../facts.js";
import type { QueryInlining } from "../plan.js";
import type { Rule } from "./catalog.js";
import {
  binary,
  commaList,
  constStatement,
  debugGate,
  debugGated,
  declaration,
  elementAt,
  member,
  namespaceCall,
  numeric,
  string,
} from "./expressions.js";
import { MATCHER_LOCALS, rowFlagTest, type RowSelection } from "./filter.js";
import type { NameGenerator } from "./names.js";
import { matcherBranch } from "./runtime-filter.js";

/** The base name of each local a query adds around its row loops. */
const QUERY_LOCALS = {
  debug: "debug",
  resolved: "resolved",
  storages: "storages",
  matchers: "matchers",
  index: "s",
  ...MATCHER_LOCALS,
} as const;

/** The rule of each way a call writes its target. */
const TARGET_RULES: Readonly<Record<TargetForm, Rule>> = {
  hoistable: "query-target-hoisted",
  kept: "query-target-kept",
  "non-literal": "query-target-value",
};

/** What a {@link QueryPass} is built from, and where it records its names and rules. */
export interface QueryParts {
  readonly inlining: QueryInlining;
  /** The view uses of the call's callback. */
  readonly uses: readonly ViewUse[];
  /** The name of the loop's storage local. */
  readonly storage: string;
  readonly names: NameGenerator;
  readonly applied: Set<Rule>;
  /** The name of the preamble's namespace import of the internal entry. */
  readonly namespace: string;
  /** The runtime's `DEBUG` initializer, which the component guard copies as its gate. */
  readonly debug: Expression;
}

/** The statements an inlined query wraps around the row loops of one storage. */
export class QueryPass implements RowSelection {
  readonly locals: readonly string[] = Object.values(QUERY_LOCALS);
  /** The file-level slot holding the call's target; undefined when each call evaluates it. */
  readonly site: string | undefined;
  readonly #parts: QueryParts;
  /** The checks of the touched components against the storage, run under `DEBUG`. */
  readonly #checks: readonly Expression[];
  readonly #debug: string;
  readonly #storages: string;
  readonly #matchers: string;
  readonly #matcher: string;

  /**
   * @param parts - The call's inlining and uses, and what its statements are built from.
   * @throws Error when the callback uses a component the target does not name.
   */
  constructor(parts: QueryParts) {
    this.#parts = parts;
    const { inlining, names, applied } = parts;
    applied.add(TARGET_RULES[inlining.target.form]);
    this.#checks = this.#componentChecks();
    if (this.#checks.length > 0) applied.add("component-guard");
    const hoistable = inlining.target.form === "hoistable";
    this.site = hoistable ? names.unique(QUERY_LOCALS.site) : undefined;
    this.#debug = names.unique(QUERY_LOCALS.debug);
    this.#storages = names.unique(QUERY_LOCALS.storages);
    this.#matchers = names.unique(QUERY_LOCALS.matchers);
    this.#matcher = names.unique(QUERY_LOCALS.matcher);
  }

  /**
   * The statements that run once per call, before any storage: the resolution of the target, and
   * whether the runtime's `DEBUG` holds, when a check reads it.
   *
   * @param world - The call's world argument, evaluated once, before the target.
   * @param target - The call's target argument, evaluated once, or once per file run for a
   *   hoistable literal.
   * @returns The statements.
   */
  resolve(world: Expression, target: Expression): Statement[] {
    const { names, namespace, debug } = this.#parts;
    const resolved = names.unique(QUERY_LOCALS.resolved);
    const value =
      this.site === undefined
        ? target
        : binary(createIdentifier(this.site), SyntaxKind.QuestionQuestionEqualsToken, target);
    const read = (key: string): Expression => member(createIdentifier(resolved), key);
    const declarations = [
      declaration(resolved, namespaceCall(namespace, "resolveQueryTarget", [world, value])),
      declaration(this.#storages, read("storages")),
      declaration(this.#matchers, read("matchers")),
    ];
    if (this.#checks.length > 0) declarations.push(declaration(this.#debug, debugGate(debug)));
    return [constStatement(declarations)];
  }

  /**
   * The row loops of one storage.
   *
   * @param row - The name of the row index.
   * @param rowLoop - Builds a row loop from the test a row must pass, or from `undefined` to visit
   *   every row.
   * @returns The branch, taking the loop without a row test in a storage whose every row matches.
   */
  loops(row: string, rowLoop: (rowTest: Expression | undefined) => Statement): Statement[] {
    const { inlining, names } = this.#parts;
    const matcher = this.#matcher;
    const hoists: Statement[] = [];
    let matched: string | undefined;
    if (inlining.mode === "hoisted") {
      matched = names.unique(QUERY_LOCALS.matched);
      const flags = member(createIdentifier(matcher), "matched");
      hoists.push(constStatement([declaration(matched, flags)]));
    }
    const filtered = [...hoists, rowLoop(rowFlagTest(matcher, matched, row))];
    return [matcherBranch(matcher, rowLoop(undefined), filtered)];
  }

  /**
   * The loop over the storages the target resolved to. A storage registered by the callback is in a
   * later resolution, never in the one this loop holds.
   *
   * @param rows - The statements running the rows of one storage.
   * @returns The loop, which checks the touched components of each storage, an empty one included,
   *   before `rows`.
   */
  storageLoop(rows: readonly Statement[]): Statement {
    const { names, storage } = this.#parts;
    const index = names.unique(QUERY_LOCALS.index);
    const id = (): Expression => createIdentifier(index);
    const paired = constStatement([
      declaration(storage, elementAt(createIdentifier(this.#storages), id())),
      declaration(this.#matcher, elementAt(createIdentifier(this.#matchers), id())),
    ]);
    return createForStatement(
      createVariableDeclarationList([declaration(index, numeric("0"))], NodeFlags.Let),
      binary(id(), SyntaxKind.LessThanToken, member(createIdentifier(this.#storages), "length")),
      createPostfixUnaryExpression(createIdentifier(index), SyntaxKind.PlusPlusToken),
      createBlock([paired, ...this.#guard(), ...rows], true),
    );
  }

  /**
   * The checks of the touched components against the storage, under the gate read once per call.
   *
   * @returns `<debug> && (<check>, ...)`, or none when the callback touches no component.
   */
  #guard(): Statement[] {
    const checks = [...this.#checks];
    const last = checks.pop();
    if (last === undefined) return [];
    const check = debugGated(createIdentifier(this.#debug), commaList(...checks, last));
    return [createExpressionStatement(check)];
  }

  /**
   * The check of each component the callback touches, in the order its uses first name them, against
   * the fields and kinds its type claims. An untouched component is not checked, as the rows then
   * never depend on what its type claims.
   *
   * @returns `<namespace>.assertComponentShape(storage, "<name>", "<key>")` for each.
   * @throws Error when the callback uses a component the target does not name.
   */
  #componentChecks(): Expression[] {
    const { inlining, uses, storage, namespace } = this.#parts;
    const touched = new Set(uses.map(({ comp }) => comp).filter((comp) => comp !== ""));
    return [...touched].map((name) => {
      const component = inlining.target.components.find((named) => named.name === name);
      if (component === undefined) throw new Error(`emit: the target names no component ${name}`);
      return namespaceCall(namespace, "assertComponentShape", [
        createIdentifier(storage),
        string(name),
        string(componentKey(component)),
      ]);
    });
  }
}
