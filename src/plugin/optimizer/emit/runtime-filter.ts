/**
 * The parts of an inlined call that a non-literal filter adds: the temp the filter is evaluated
 * into and the runtime's argument check, once for the call; and in the pass over each storage, the
 * resolution of the filter against the storage, which picks the unfiltered loop, the filtered one,
 * or neither, as `eachStorage` and `eachStorageMatched` (`src/ecstatic/entity/each.ts`) do.
 *
 * Each pass caches its resolution in a slot of its own at the call site, an uninitialized
 * file-level `var` the call site fills with `??=`, so a loop that runs before its module's body
 * still finds it. The slot holds a snapshot of the last resolution's inputs: the storage, the
 * filter object, each axis, and a copy of each axis's elements. A call whose inputs are all `===`
 * to the snapshot's reuses its matcher. That is sound because `resolveFilterMasks` depends only on
 * the storage's fixed component maps and on the listed components. The hit check is written out at
 * the call site, never behind a helper call, and each axis is read once per pass, so a getter on an
 * axis runs once per storage, as it does when the runtime's `normalizeFilter` reads it.
 */

import { type Expression, NodeFlags, type Statement, SyntaxKind } from "typescript/ast";
import {
  createBlock,
  createExpressionStatement,
  createForStatement,
  createIdentifier,
  createIfStatement,
  createPostfixUnaryExpression,
  createSpreadElement,
  createTypeOfExpression,
  createVariableDeclarationList,
} from "typescript/ast/factory";
import { isExpression } from "typescript/ast/is";

import { FILTER_AXES, type FilterAxis } from "../facts.js";
import { tableNode } from "../nodes.js";
import type { Mode, RuntimePlannedFilter } from "../plan.js";
import type { Rule } from "./catalog.js";
import {
  arrayLiteral,
  assignTo,
  binary,
  conditional,
  constStatement,
  constStatements,
  declaration,
  elementAt,
  keyword,
  letStatement,
  member,
  namespaceCall,
  negate,
  numeric,
  string,
  undefinedValue,
} from "./expressions.js";
import {
  type EvaluationParts,
  flaggedRows,
  MatcherSlot,
  type RowFilter,
  SLOT,
  slotInit,
} from "./filter.js";
import type { NameGenerator } from "./names.js";

/** The snapshot key, and the base name of the local, of each axis's elements as resolved. */
const IDS = { all: "allIds", any: "anyIds", none: "noneIds" } as const satisfies Record<
  FilterAxis,
  string
>;

/** The base name of each local a loop with a non-literal filter adds, its slot's aside. */
const RUNTIME_FILTER_LOCALS = {
  filter: "filter",
  array: "array",
  all: "all",
  any: "any",
  none: "none",
  hit: "hit",
  ids: "ids",
  index: "k",
} as const;

/** What a {@link RuntimeFilterPass} is built from, and where it records its names and rules. */
export interface RuntimeFilterParts {
  readonly filter: RuntimePlannedFilter;
  /** The name of the temp holding the filter's value, as {@link evaluateFilter} names it. */
  readonly filterLocal: string;
  readonly mode: Mode;
  readonly names: NameGenerator;
  readonly applied: Set<Rule>;
  /** The name of the preamble's namespace import of the internal entry. */
  readonly namespace: string;
}

/** One axis the loop reads from the filter value. */
interface Axis {
  readonly key: FilterAxis;
  /** The name of the local holding the axis as read: the filter's own for a component array. */
  readonly local: string;
  /**
   * The name of the local holding the axis as resolved, an empty array in place of an absent one;
   * `undefined` for a component array's one axis, which is never absent.
   */
  readonly resolved: string | undefined;
}

/** The locals the snapshot compare of one axis reads and writes. */
interface CompareLocals {
  readonly hit: string;
  readonly ids: string;
  readonly index: string;
}

function id(name: string): Expression {
  return createIdentifier(name);
}

/**
 * An element read by index.
 *
 * @param array - The name of the array local.
 * @param index - The name of the index local.
 * @returns `array[index]`.
 */
function at(array: string, index: string): Expression {
  return elementAt(id(array), id(index));
}

/**
 * Strict equality.
 *
 * @param left - The left operand.
 * @param right - The right operand.
 * @returns `left === right`.
 */
function same(left: Expression, right: Expression): Expression {
  return binary(left, SyntaxKind.EqualsEqualsEqualsToken, right);
}

/**
 * Every operand joined by `&&`.
 *
 * @param operands - The operands, first to last.
 * @returns `first && ... && last`.
 */
function every(...operands: readonly [Expression, ...Expression[]]): Expression {
  return operands.reduce((all, next) => binary(all, SyntaxKind.AmpersandAmpersandToken, next));
}

/**
 * A fresh array, its elements spread from an iterable, as `resolveFilterMasks` iterates an axis.
 *
 * @param iterable - The iterable.
 * @returns `[...iterable]`.
 */
function copied(iterable: Expression): Expression {
  return arrayLiteral([createSpreadElement(iterable)]);
}

/**
 * An empty array, which `resolveFilterMasks` reads as an unconstrained axis.
 *
 * @returns `[]`.
 */
function emptyArray(): Expression {
  return arrayLiteral([]);
}

/** The value of a call's non-literal filter, evaluated once ahead of the passes that read it. */
export interface EvaluatedFilter {
  /** The statements evaluating the filter into its temp and checking it. */
  readonly statements: Statement[];
  readonly filterLocal: string;
}

/** What a non-literal filter is evaluated from, and what its argument check calls through. */
interface FilterEvaluationParts extends EvaluationParts {
  /** The name of the preamble's namespace import of the internal entry. */
  readonly namespace: string;
}

/**
 * Evaluates a non-literal filter into its temp, then throws as the runtime's `each` does when the
 * value is not an object or is `null`.
 *
 * @param filter - The planned filter.
 * @param parts - The node table the filter is in, the generator of the temp's name, and the name of
 *   the preamble's namespace import of the internal entry.
 * @returns `const filter = <filter>;` and the argument check, and the temp's name.
 * @throws Error when the filter expression is not in the node table or is no expression.
 */
export function evaluateFilter(
  filter: RuntimePlannedFilter,
  { table, names, namespace }: FilterEvaluationParts,
): EvaluatedFilter {
  const value = tableNode(table, filter.node, "filter", isExpression);
  const filterLocal = names.local(RUNTIME_FILTER_LOCALS.filter);
  const notObject = binary(
    binary(
      createTypeOfExpression(id(filterLocal)),
      SyntaxKind.ExclamationEqualsEqualsToken,
      string("object"),
    ),
    SyntaxKind.BarBarToken,
    same(id(filterLocal), keyword(SyntaxKind.NullKeyword)),
  );
  const thrown = namespaceCall(namespace, "throwInvalidEachArguments", []);
  const statements = [
    constStatement([declaration(filterLocal, value)]),
    createIfStatement(notObject, createExpressionStatement(thrown)),
  ];
  return { statements, filterLocal };
}

/** The statements and reads a non-literal filter adds to the pass over one storage. */
export class RuntimeFilterPass implements RowFilter {
  /** A filter resolved at runtime may match, so the loop is always built. */
  readonly skips = false;
  readonly #parts: RuntimeFilterParts;
  readonly #slot = new MatcherSlot();

  /**
   * @param parts - The pass's filter and what its statements are built from.
   */
  constructor(parts: RuntimeFilterParts) {
    this.#parts = parts;
    const { filter, applied } = parts;
    applied.add("filter-runtime");
    applied.add(`filter-runtime-${filter.form}`);
  }

  /**
   * The name of the file-level slot the loop caches its resolution in, once
   * {@link RuntimeFilterPass.matcher} has taken it.
   */
  get site(): string | undefined {
    return this.#slot.site;
  }

  /**
   * The `DEBUG` check of a literal filter's elements, which a filter resolved at runtime has no
   * counterpart of: the loop resolves by descriptor identity, as the runtime does.
   *
   * @returns No statement.
   */
  guard(): Statement[] {
    return [];
  }

  /**
   * The statements that read each axis once, compare the storage, the filter, its axes, and their
   * elements with the pass's snapshot, and on a miss resolve the axes with
   * `resolveFilterMasks` and refresh the snapshot. They run before the row count is read, as the
   * runtime resolves the filter before testing it, so a matcher is registered even on an empty
   * storage.
   *
   * @param storage - The name of the loop's storage local.
   * @returns The statements, after which the matcher local holds the resolution: `false`, the
   *   trivial matcher, or the storage's matcher for the filter's masks.
   */
  matcher(storage: string): Statement[] {
    const { names } = this.#parts;
    const { site, matcher, slot } = this.#slot.take(names);
    const hit = names.local(RUNTIME_FILTER_LOCALS.hit);
    const { reads, axes } = this.#axes();
    const locals = {
      hit,
      ids: names.local(RUNTIME_FILTER_LOCALS.ids),
      index: names.local(RUNTIME_FILTER_LOCALS.index),
    };
    // A component array is its own `all` axis, which the filter's identity already compares.
    const own = this.#parts.filter.form === "array" ? [] : axes;
    const keys = [
      SLOT.storage,
      SLOT.filter,
      ...own.map(({ key }) => key),
      ...axes.map(({ key }) => IDS[key]),
      SLOT.matcher,
    ];
    const identities = every(
      same(slot(SLOT.storage), id(storage)),
      same(slot(SLOT.filter), id(this.#parts.filterLocal)),
      ...own.map(({ key, local }) => same(slot(key), id(local))),
    );
    return [
      ...reads,
      slotInit(site, keys),
      letStatement([declaration(hit, identities)]),
      ...axes.map((axis) => this.#elementCheck(axis, slot(IDS[axis.key]), locals)),
      letStatement([declaration(matcher, slot(SLOT.matcher))]),
      createIfStatement(negate(id(hit)), createBlock(this.#miss(storage, axes, own, slot), true)),
    ];
  }

  /**
   * The branch between the unfiltered and the filtered row loop, which hoists the filtered loop's
   * statements into the branch. In hoisted mode the filtered loop alone reads the matcher's row
   * flags into a local once per pass; in realloc-safe mode it reads them through the matcher.
   *
   * @param row - The name of the row index.
   * @param rowLoop - Builds a row loop from the test a row must pass, or from `undefined` to visit
   *   every row.
   * @returns The branch, taking the unfiltered loop when the matcher's three masks are 0, as
   *   `eachStorageMatched` treats the trivial matcher, and the filtered loop otherwise.
   * @throws Error when {@link RuntimeFilterPass.matcher} has not run.
   */
  loops(row: string, rowLoop: (rowTest: Expression | undefined) => Statement): Statement[] {
    const unfiltered = rowLoop(undefined);
    const matcher = this.#requireMatcher();
    const filtered = flaggedRows({ ...this.#parts, matcher, row }, rowLoop);
    return [matcherBranch(matcher, unfiltered, filtered)];
  }

  /**
   * The counted statements, run when the filter resolved to a matcher, as the runtime returns before
   * reading the row count when the resolution is `false`.
   *
   * @param counted - The row count read and the loops.
   * @returns `if (matcher !== false) { counted }`.
   * @throws Error when {@link RuntimeFilterPass.matcher} has not run.
   */
  gated(counted: Statement[]): Statement[] {
    const resolved = binary(
      id(this.#requireMatcher()),
      SyntaxKind.ExclamationEqualsEqualsToken,
      keyword(SyntaxKind.FalseKeyword),
    );
    return [createIfStatement(resolved, createBlock(counted, true))];
  }

  /**
   * The axes the filter's form reads, and the statements reading them once each: none for a
   * component array, which is its own `all` axis; each key of a filter object; and, for a value that
   * may be either, each key unless `Array.isArray` holds, as `normalizeFilter` tells them apart.
   *
   * @returns The statements and the axes.
   */
  #axes(): { reads: Statement[]; axes: Axis[] } {
    const { form } = this.#parts.filter;
    const { names } = this.#parts;
    const filter = id(this.#parts.filterLocal);
    if (form === "array") {
      return {
        reads: [],
        axes: [{ key: "all", local: this.#parts.filterLocal, resolved: undefined }],
      };
    }
    const axes = FILTER_AXES.map((key) => ({
      key,
      local: names.local(RUNTIME_FILTER_LOCALS[key]),
      resolved: names.local(IDS[key]),
    }));
    if (form === "object") {
      const reads = axes.map(({ key, local }) => declaration(local, member(filter, key)));
      return { reads: [constStatement(reads)], axes };
    }
    const array = names.local(RUNTIME_FILTER_LOCALS.array);
    const isArray = namespaceCall(this.#parts.namespace, "isArray", [filter]);
    const read = (key: FilterAxis): Expression =>
      conditional(id(array), key === "all" ? filter : undefinedValue(), member(filter, key));
    return {
      reads: [
        constStatement([declaration(array, isArray)]),
        constStatement(axes.map(({ key, local }) => declaration(local, read(key)))),
      ],
      axes,
    };
  }

  /**
   * The check that an axis holds the elements of the snapshot's copy, by length and by index,
   * clearing the hit flag on the first difference. An axis that may be absent is checked only when
   * present: an absent one is already `===` to the snapshot's.
   *
   * @param axis - The axis checked.
   * @param copy - The snapshot's copy of the axis's elements.
   * @param locals - The names of the hit flag, the copy's local, and the index.
   * @returns `if (hit) { const ids = copy; hit = axis.length === ids.length; for (...) hit =
   *   axis[k] === ids[k]; }`.
   */
  #elementCheck(axis: Axis, copy: Expression, locals: CompareLocals): Statement {
    const { hit, ids, index } = locals;
    const present = binary(
      id(axis.local),
      SyntaxKind.ExclamationEqualsToken,
      keyword(SyntaxKind.NullKeyword),
    );
    const test = axis.resolved === undefined ? id(hit) : every(id(hit), present);
    const length = (array: string): Expression => member(id(array), "length");
    const loop = createForStatement(
      createVariableDeclarationList([declaration(index, numeric("0"))], NodeFlags.Let),
      every(id(hit), binary(id(index), SyntaxKind.LessThanToken, length(ids))),
      createPostfixUnaryExpression(id(index), SyntaxKind.PlusPlusToken),
      createExpressionStatement(assignTo(id(hit), same(at(axis.local, index), at(ids, index)))),
    );
    const block = [
      constStatement([declaration(ids, copy)]),
      createExpressionStatement(assignTo(id(hit), same(length(axis.local), length(ids)))),
      loop,
    ];
    return createIfStatement(test, createBlock(block, true));
  }

  /**
   * Resolves the axes on a snapshot miss and refreshes the snapshot. The snapshot is written only
   * once the resolution returned, so a throw leaves it as it was.
   *
   * @param storage - The name of the loop's storage local.
   * @param axes - The axes the filter's form reads.
   * @param own - The axes the snapshot keeps apart from the filter's identity.
   * @param slot - A member of the call site's slot.
   * @returns The statements defaulting each absent axis to an empty array, resolving the axes
   *   through `resolveFilterMasks`, and refreshing the snapshot.
   * @throws Error when {@link RuntimeFilterPass.matcher} has not run.
   */
  #miss(
    storage: string,
    axes: readonly Axis[],
    own: readonly Axis[],
    slot: (key: string) => Expression,
  ): Statement[] {
    const matcher = this.#requireMatcher();
    const defaults = axes.flatMap(({ local, resolved }) =>
      resolved === undefined
        ? []
        : [
            declaration(
              resolved,
              binary(id(local), SyntaxKind.QuestionQuestionToken, emptyArray()),
            ),
          ],
    );
    const resolvedOf = (axis: Axis): Expression => id(axis.resolved ?? axis.local);
    const args = FILTER_AXES.map((key) => {
      const axis = axes.find((candidate) => candidate.key === key);
      return axis === undefined ? emptyArray() : resolvedOf(axis);
    });
    const assignments = [
      assignTo(
        id(matcher),
        namespaceCall(this.#parts.namespace, "resolveFilterMasks", [id(storage), ...args]),
      ),
      assignTo(slot(SLOT.storage), id(storage)),
      assignTo(slot(SLOT.filter), id(this.#parts.filterLocal)),
      ...own.map(({ key, local }) => assignTo(slot(key), id(local))),
      ...axes.map((axis) => assignTo(slot(IDS[axis.key]), copied(resolvedOf(axis)))),
      assignTo(slot(SLOT.matcher), id(matcher)),
    ];
    return [
      ...constStatements(defaults),
      ...assignments.map((assignment) => createExpressionStatement(assignment)),
    ];
  }

  /**
   * The matcher local's name.
   *
   * @returns The name {@link RuntimeFilterPass.matcher} took.
   * @throws Error when {@link RuntimeFilterPass.matcher} has not run.
   */
  #requireMatcher(): string {
    const matcher = this.#slot.matcher;
    if (matcher === undefined) {
      throw new Error("emit: a non-literal filter's matcher is read before it is resolved");
    }
    return matcher;
  }
}

/**
 * The branch between the row loop visiting every row and the one visiting the rows a matcher flags,
 * as `eachStorageMatched` tells the trivial matcher from the others.
 *
 * @param matcher - The name of the matcher local.
 * @param unfiltered - The loop visiting every row.
 * @param filtered - The statements of the loop visiting the rows the matcher flags.
 * @returns `if (<masks are 0>) { unfiltered } else { filtered }`.
 */
export function matcherBranch(
  matcher: string,
  unfiltered: Statement,
  filtered: Statement[],
): Statement {
  const zero = (mask: string): Expression => same(member(id(matcher), mask), numeric("0"));
  const trivial = every(zero("allMask"), zero("anyMask"), zero("noneMask"));
  return createIfStatement(trivial, createBlock([unfiltered], true), createBlock(filtered, true));
}
