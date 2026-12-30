/**
 * The parts of an inlined call that a literal filter adds: the temps its elements are evaluated
 * into, once for the call; and in the pass over each storage, the `DEBUG` guard that checks each
 * element against the storage as the fold took it, and, for a Masked fold, the matcher the loop
 * reads its row flags from.
 *
 * A Masked pass caches the storage's matcher in a slot of its own at the call site: an
 * uninitialized file-level `var` the call site fills with `??=`. A slot holds one storage, so
 * passes sharing one would each evict the other's matcher. A loop can run while its module is still
 * loading, when a circular import calls it before the module's body has run; a `var` binding exists
 * as `undefined` by then, a top-level `let` or `const` would throw. The cache is sound because
 * `matcherFor` returns the storage's existing matcher for the same masks, matchers are never
 * removed, and growth replaces `matched` on the same matcher object: the slot keeps the matcher,
 * and the loop reads `matched` from it on every call.
 */

import { type Expression, NodeFlags, type Statement, SyntaxKind } from "typescript/ast";
import {
  createBlock,
  createExpressionStatement,
  createIdentifier,
  createIfStatement,
  createVariableDeclarationList,
  createVariableStatement,
} from "typescript/ast/factory";
import { isExpression } from "typescript/ast/is";

import type { NamedComponent, NodeID } from "../facts.js";
import type { MaskedFold } from "../fold.js";
import { type NodeTable, tableNode } from "../nodes.js";
import type { FoldedPlannedFilter, Mode } from "../plan.js";
import type { Rule } from "./catalog.js";
import {
  assignTo,
  binary,
  constStatement,
  debugChecks,
  debugGate,
  declaration,
  elementAt,
  keyword,
  letStatement,
  member,
  namespaceCall,
  numeric,
  recordLiteral,
  undefinedValue,
} from "./expressions.js";
import type { NameGenerator } from "./names.js";

/** The base name of each local a pass adds to hold its call-site slot and matcher. */
export const MATCHER_LOCALS = { site: "site", matcher: "matcher", matched: "matched" } as const;

/**
 * The keys of the call-site slot a filtered loop caches its resolution in: the storage it resolved
 * against, the filter value it resolved (a non-literal filter only), and the matcher it got.
 */
export const SLOT = { storage: "s", filter: "f", matcher: "m" } as const;

/** What decides which rows of a storage a loop visits. */
export interface RowSelection {
  /**
   * The row loops of one storage. A {@link RowFilter} takes its matcher first, through
   * {@link RowFilter.matcher}.
   *
   * @param row - The name of the row index.
   * @param rowLoop - Builds a row loop from the test a row must pass, or from `undefined` to visit
   *   every row.
   * @returns The pass's hoisted statements and its loop, or the branch between the unfiltered and
   *   filtered loops for a matcher resolved at runtime.
   * @throws Error when a filter resolved at runtime has its matcher read before it is resolved.
   */
  loops(row: string, rowLoop: (rowTest: Expression | undefined) => Statement): Statement[];
}

/** What a loop reads from its filter's pass, whether the filter is folded or resolved at runtime. */
export interface RowFilter extends RowSelection {
  /** Whether the pass leaves no row the loop could visit, so the loop runs no row loop at all. */
  readonly skips: boolean;
  /** The file-level slot the pass caches its resolution in, once its matcher has been read. */
  readonly site: string | undefined;
  /** The `DEBUG` check of the filter's elements against the storage; none for a pass without one. */
  guard(storage: string): Statement[];
  /**
   * Resolves the filter against the storage into the pass's matcher, which the pass caches in its
   * slot of the call site. Call it before {@link RowSelection.loops}, which reads the matcher it
   * takes.
   *
   * @param storage - The name of the loop's storage local.
   * @returns The statements resolving the filter into the matcher.
   */
  matcher(storage: string): Statement[];
  /**
   * The row count read and the loops, gated on the filter's resolution. Call it after
   * {@link RowFilter.matcher}.
   *
   * @param counted - The row count read and the loops.
   * @returns `counted`, under `if (matcher !== false)` for a filter resolved at runtime.
   * @throws Error when a filter resolved at runtime has its matcher read before it is resolved.
   */
  gated(counted: Statement[]): Statement[];
}

/** The pass of a loop without a filter, which adds nothing and visits every row. */
export const NO_FILTER: RowFilter = {
  skips: false,
  site: undefined,
  guard: () => [],
  matcher: () => [],
  loops: (_row, rowLoop) => [rowLoop(undefined)],
  gated: (counted) => counted,
};

/**
 * The statement that fills a call-site slot on its first run.
 *
 * @param site - The name of the slot's file-level variable.
 * @param keys - The slot keys, in the order they are declared.
 * @returns `site ??= { key: void 0, ... };`.
 */
export function slotInit(site: string, keys: readonly string[]): Statement {
  const empty = recordLiteral(keys.map((key) => [key, undefinedValue()] as const));
  return createExpressionStatement(
    binary(createIdentifier(site), SyntaxKind.QuestionQuestionEqualsToken, empty),
  );
}

/** The names {@link MatcherSlot.take} chose, and the reader of the slot's members. */
interface TakenSlot {
  /** The name of the slot's file-level variable. */
  readonly site: string;
  /** The name of the local holding the matcher. */
  readonly matcher: string;
  /** Reads the slot member named by `key`, as `site.key`. */
  readonly slot: (key: string) => Expression;
}

/** The names a pass gives its call-site slot and its matcher local, once the pass has taken them. */
export class MatcherSlot {
  #site: string | undefined;
  #matcher: string | undefined;

  /** The name of the slot's file-level variable, once {@link MatcherSlot.take} has run. */
  get site(): string | undefined {
    return this.#site;
  }

  /** The name of the matcher local, once {@link MatcherSlot.take} has run. */
  get matcher(): string | undefined {
    return this.#matcher;
  }

  /**
   * Chooses the names of the slot and of the matcher local, in that order.
   *
   * @param names - The generator the names are drawn from.
   * @returns The two names and a reader of the slot's members.
   */
  take(names: NameGenerator): TakenSlot {
    const site = names.local(MATCHER_LOCALS.site);
    const matcher = names.local(MATCHER_LOCALS.matcher);
    this.#site = site;
    this.#matcher = matcher;
    return { site, matcher, slot: (key) => member(createIdentifier(site), key) };
  }
}

/** What a call's filter argument is evaluated from, and where its temps take their names. */
export interface EvaluationParts {
  readonly table: NodeTable;
  readonly names: NameGenerator;
}

/** The elements of a call's literal filter, evaluated once ahead of the passes that read them. */
export interface EvaluatedElements {
  /** The `const` statement evaluating every element into its temp; none without elements. */
  readonly temps: Statement[];
  /**
   * The name of each element's temp by the element's node, in source order, which is the order the
   * runtime call evaluates the elements in.
   */
  readonly locals: ReadonlyMap<NodeID, string>;
}

/**
 * Evaluates every element of a literal filter into its temp, in source order, as the runtime call
 * evaluates its filter argument.
 *
 * @param elements - The filter's elements, in any order.
 * @param parts - The node table the elements are in, and the generator of the temps' names.
 * @returns The statement and the temps' names.
 * @throws Error when an element is not in the node table or is no expression.
 */
export function evaluateElements(
  elements: readonly NamedComponent[],
  { table, names }: EvaluationParts,
): EvaluatedElements {
  const located = elements
    .map(({ node }) => ({ node, value: tableNode(table, node, "filter element", isExpression) }))
    .toSorted((a, b) => a.value.pos - b.value.pos)
    .map(({ node, value }) => ({ node, value, temp: names.local("element") }));
  const declarations = located.map(({ value, temp }) => declaration(temp, value));
  return {
    temps: declarations.length === 0 ? [] : [constStatement(declarations)],
    locals: new Map(located.map(({ node, temp }) => [node, temp])),
  };
}

/** What a {@link FilterPass} is built from, and where it records its names and rules. */
export interface FilterParts {
  readonly filter: FoldedPlannedFilter;
  /** The temps of the elements of the call's filter, from {@link evaluateElements}. */
  readonly locals: EvaluatedElements["locals"];
  readonly mode: Mode;
  readonly names: NameGenerator;
  readonly applied: Set<Rule>;
  /** The name of the preamble's namespace import of the internal entry. */
  readonly namespace: string;
  /** The runtime's `DEBUG` initializer, which the element guard copies as its gate. */
  readonly debug: Expression;
}

/** The statements and reads a literal filter adds to the pass over one storage. */
export class FilterPass implements RowFilter {
  readonly #parts: FilterParts;
  readonly #slot = new MatcherSlot();

  /**
   * @param parts - The pass's filter and what its statements are built from.
   */
  constructor(parts: FilterParts) {
    this.#parts = parts;
    const { filter, applied } = parts;
    applied.add(`filter-${filter.fold.kind}`);
    if (filter.elements.length > 0) applied.add("filter-element-guard");
  }

  /** Whether the fold leaves no row the loop could visit, so it runs no row loop at all. */
  get skips(): boolean {
    return this.#parts.filter.fold.kind === "skip";
  }

  /**
   * The name of the file-level slot the loop caches its matcher in, once {@link FilterPass.matcher}
   * has taken it.
   */
  get site(): string | undefined {
    return this.#slot.site;
  }

  /**
   * The `DEBUG` check that each element is in the storage's component set exactly when the fold
   * took it as present. Its gate is a parenthesized copy of the runtime's `DEBUG` initializer, and
   * it reads no binding of the file but the namespace import and the loop's own locals.
   *
   * @param storage - The name of the loop's storage local.
   * @returns `(<DEBUG initializer>) && (<namespace>.assertFilterMember(storage, element, present),
   *   ...)`, in source order, or none for a filter without elements.
   */
  guard(storage: string): Statement[] {
    const { filter, locals, namespace, debug } = this.#parts;
    const present = new Set(
      filter.elements
        .filter((_, index) => filter.fold.present[index] === true)
        .map(({ node }) => node),
    );
    const checks = [...locals].map(([node, temp]) =>
      namespaceCall(namespace, "assertFilterMember", [
        createIdentifier(storage),
        createIdentifier(temp),
        keyword(present.has(node) ? SyntaxKind.TrueKeyword : SyntaxKind.FalseKeyword),
      ]),
    );
    return debugChecks(debugGate(debug), checks);
  }

  /**
   * For a Masked fold, the statements that read the storage's matcher for the folded masks from the
   * pass's slot, calling `matcherFor` only when the slot holds another storage. The matcher is
   * registered before the row count is tested, as the runtime resolves the filter before it.
   *
   * @param storage - The name of the loop's storage local.
   * @returns The statements, or none when the fold is not Masked.
   */
  matcher(storage: string): Statement[] {
    const { fold } = this.#parts.filter;
    if (fold.kind !== "masked") return [];
    const { site, matcher, slot } = this.#slot.take(this.#parts.names);
    return [
      slotInit(site, [SLOT.storage, SLOT.matcher]),
      letStatement([declaration(matcher, slot(SLOT.matcher))]),
      createIfStatement(
        binary(
          slot(SLOT.storage),
          SyntaxKind.ExclamationEqualsEqualsToken,
          createIdentifier(storage),
        ),
        createBlock(
          [
            createExpressionStatement(
              assignTo(createIdentifier(matcher), this.#matcherFor(storage, fold)),
            ),
            createExpressionStatement(assignTo(slot(SLOT.storage), createIdentifier(storage))),
            createExpressionStatement(assignTo(slot(SLOT.matcher), createIdentifier(matcher))),
          ],
          true,
        ),
      ),
    ];
  }

  /**
   * The row loop under the matcher's row test, as {@link flaggedRows} builds it.
   *
   * @param row - The name of the row index.
   * @param rowLoop - Builds a row loop from the test a row must pass, or from `undefined` to visit
   *   every row.
   * @returns The hoisted statement, if any, and the row loop, which visits every row without a
   *   matcher.
   */
  loops(row: string, rowLoop: (rowTest: Expression | undefined) => Statement): Statement[] {
    const { matcher } = this.#slot;
    if (matcher === undefined) return [rowLoop(undefined)];
    return flaggedRows({ ...this.#parts, matcher, row }, rowLoop);
  }

  /**
   * The counted statements, which a literal filter runs unconditionally.
   *
   * @param counted - The row count read and the loops.
   * @returns `counted`.
   */
  gated(counted: Statement[]): Statement[] {
    return counted;
  }

  /**
   * `matcherFor(storage, all, any, none)` through the namespace import.
   *
   * @param storage - The name of the loop's storage local.
   * @param fold - The Masked fold whose masks are passed.
   * @returns The call.
   */
  #matcherFor(storage: string, fold: MaskedFold): Expression {
    return namespaceCall(this.#parts.namespace, "matcherFor", [
      createIdentifier(storage),
      numeric(String(fold.all)),
      numeric(String(fold.any)),
      numeric(String(fold.none)),
    ]);
  }
}

/** What {@link flaggedRows} reads a row's flag through. */
export interface FlaggedRows {
  /** The name of the matcher local. */
  readonly matcher: string;
  /** The name of the row index. */
  readonly row: string;
  readonly mode: Mode;
  readonly names: NameGenerator;
}

/**
 * The row loop over the rows a matcher flags, reading a row's flag when the loop reaches it. In
 * hoisted mode the flags are read into a local once per storage: a hoisted body never grows the
 * storage, and `enable` and `disable` write into that same array. In realloc-safe mode they are read
 * through the matcher, whose `matched` growth replaces.
 *
 * @param rows - The matcher and row index, the loop's mode, and the generator of its names.
 * @param rowLoop - Builds a row loop from the test a row must pass.
 * @returns The statement hoisting the flags, in hoisted mode, and the loop testing
 *   `matched[i] !== 0`.
 */
export function flaggedRows(
  { matcher, row, mode, names }: FlaggedRows,
  rowLoop: (rowTest: Expression) => Statement,
): Statement[] {
  const matched = member(createIdentifier(matcher), "matched");
  const loop = (flags: Expression): Statement => {
    const flag = elementAt(flags, createIdentifier(row));
    return rowLoop(binary(flag, SyntaxKind.ExclamationEqualsEqualsToken, numeric("0")));
  };
  if (mode !== "hoisted") return [loop(matched)];
  const local = names.local(MATCHER_LOCALS.matched);
  return [constStatement([declaration(local, matched)]), loop(createIdentifier(local))];
}

/**
 * The file-level declaration of call-site slots, left uninitialized so a loop that runs before the
 * module's body finds them `undefined` rather than in their temporal dead zone.
 *
 * @param sites - The slots' names.
 * @returns `var site, ...;`.
 */
export function siteDeclarations(sites: readonly string[]): Statement {
  return createVariableStatement(
    undefined,
    createVariableDeclarationList(
      sites.map((site) => declaration(site)),
      NodeFlags.None,
    ),
  );
}
