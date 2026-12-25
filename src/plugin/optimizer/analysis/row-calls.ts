/**
 * Finds the ecstatic calls inside an iteration callback that act on the loop's current entity, and
 * reads what each one names off its syntax and static types.
 */

import {
  type CallExpression,
  type Expression,
  type ForInStatement,
  type ForOfStatement,
  type Node,
  NodeFlags,
  type ObjectLiteralElementLike,
} from "typescript/ast";
import {
  isArrayLiteralExpression,
  isBindingElement,
  isCallExpression,
  isCaseBlock,
  isCaseClause,
  isClassLikeDeclaration,
  isConditionalExpression,
  isExpression,
  isForInStatement,
  isForOfStatement,
  isForStatement,
  isIdentifier,
  isIfStatement,
  isIterationStatement,
  isObjectLiteralExpression,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isShorthandPropertyAssignment,
  isSpreadElement,
  isStringLiteral,
  isVariableDeclaration,
} from "typescript/ast/is";

import { type Checker, type CheckerSymbol, declarationsOf, resolveSymbol } from "../compiler.js";
import type { Op, RowCall, RowComponent, RowField, RowForm, RowOperands, Site } from "../facts.js";
import type { NodeTable } from "../nodes.js";
import { declarationKind, type InlineCallback, isTypeOnly, skipErased } from "../syntax.js";
import { stringLiteralValue } from "./checker-fields.js";
import { bindingOwner, componentName, consultedProperty, consultedType } from "./consulted.js";
import { forEachDeferred, forEachEvaluated, isNestedFunction } from "./evaluated.js";
import { bindsNdebug } from "./hazard.js";
import { isDestructuringAssignment, isViewReference, statementContext } from "./roles.js";
import { type PackageRoots, recognize } from "./roots.js";
import { resolvedAll } from "./shape.js";

/** The iteration call whose callback is searched. */
export interface RowCallScope {
  readonly checker: Checker;
  readonly roots: PackageRoots;
  readonly site: Site;
  /** The symbol of the callback's view parameter, resolving; undefined when it binds none. */
  readonly view: Promise<CheckerSymbol | undefined> | undefined;
}

/** The calls found in a callback, their nodes not yet registered. */
export interface RowCallReading {
  /** The number of calls that remove entities, of any copy of the package. */
  readonly despawnCalls: number;
  /** The declaration files the reading consulted, sorted and without duplicates. */
  readonly declarationFiles: readonly string[];
  /**
   * Registers the nodes of the calls on the current entity in source order and gives their facts.
   *
   * @param table - The file's node table.
   * @param hazards - The callback's hazard points.
   * @returns The calls in source order.
   */
  readonly register: (table: NodeTable, hazards: readonly Node[]) => RowCall[];
}

/** The argument counts the overloads of each op that acts on one entity's row accept. */
const ROW_ARG_COUNTS: ReadonlyMap<Op, readonly number[]> = new Map<Op, readonly number[]>([
  ["has", [3]],
  ["hasAny", [3]],
  ["enable", [3, 4]],
  ["disable", [3]],
  ["get", [3]],
  ["set", [4]],
  ["despawn", [2]],
]);

/** The ops that remove entities. */
const DESPAWNS: ReadonlySet<Op> = new Set<Op>(["despawn", "despawnMany", "destroyWorld"]);

/**
 * Finds the calls of a callback that act on the loop's current entity and runs every query their
 * facts need.
 *
 * @param scope - The iteration call the callback belongs to.
 * @param fn - The callback.
 * @returns The count of removing calls, the consulted declaration files, and a `register` function; no
 *   node is registered until it is called.
 * @throws When a consulted declaration's source file is no longer available, or the compiler process
 *   has exited.
 */
export async function prepareRowCalls(
  scope: RowCallScope,
  fn: InlineCallback,
): Promise<RowCallReading> {
  const { checker, roots, site } = scope;
  const placed = placedCalls(fn);
  const recognized = await Promise.all(
    placed.map(async ({ call }) => await recognize(checker, roots, call)),
  );
  const candidates: Candidate[] = placed.flatMap((place, i) => {
    const callee = recognized[i];
    return callee?.root === site.root && takesRow(place.call, callee.op)
      ? [{ ...place, op: callee.op }]
      : [];
  });
  const view = await scope.view;
  const files = new Set<string>();
  const iterated =
    view === undefined || candidates.length === 0 ? undefined : await iteratedConst(scope, fn);
  const reader = new RowCallReader({ checker, roots, files, view, iterated });
  const registrations = await Promise.all(
    candidates.map(async (candidate) => await reader.read(candidate)),
  );
  return {
    despawnCalls: recognized.filter((callee) => callee !== undefined && DESPAWNS.has(callee.op))
      .length,
    declarationFiles: [...files].toSorted(),
    register: (table, hazards) =>
      registrations.flatMap((register) => register?.(table, hazards) ?? []),
  };
}

// ---------------------------------------------------------------------------
// Where a call runs
// ---------------------------------------------------------------------------

/** Where code sits in a callback, which decides when it runs. */
interface Place {
  /** Whether it runs only when a nested function is called or an instance is built. */
  readonly nested: boolean;
  /** Whether a loop can run it more than once. */
  readonly repeats: boolean;
  /** The nodes written around or after it that can still run before it. */
  readonly early: readonly Node[];
  /** The nodes written before it that run after it or not at all, unless a loop repeats both. */
  readonly late: readonly Node[];
}

interface PlacedCall extends Place {
  readonly call: CallExpression;
}

/** A call of one of the ops that act on a row, of the iteration call's copy of the package. */
interface Candidate extends PlacedCall {
  readonly op: Op;
}

/**
 * Lists the calls a callback holds, nested functions included.
 *
 * @param fn - The callback.
 * @returns The calls in source order, an outer call before those in its arguments.
 */
function placedCalls(fn: InlineCallback): PlacedCall[] {
  const calls: PlacedCall[] = [];
  const walk = (node: Node, place: Place): void => {
    if (isCallExpression(node)) calls.push({ ...place, call: node });
    const nested: Place = { ...place, nested: true };
    if (isNestedFunction(node)) {
      node.forEachChild((child) => {
        if (!isTypeOnly(child)) walk(child, nested);
      });
      return;
    }
    forEachEvaluated(node, (child) => {
      walk(child, placeIn(node, child, place));
    });
    forEachDeferred(node, (part) => {
      walk(part, nested);
    });
  };
  for (const part of [...fn.parameters, fn.body]) {
    walk(part, { nested: false, repeats: false, early: [], late: [] });
  }
  // A member's decorators and computed name are walked before the rest of it.
  return calls.toSorted((a, b) => a.call.pos - b.call.pos);
}

/**
 * Where a child of a node sits, given where the node does.
 *
 * @param parent - The node.
 * @param child - A child of `parent` that runs when it runs.
 * @param place - The place of `parent`.
 * @returns The place of `child`.
 */
function placeIn(parent: Node, child: Node, place: Place): Place {
  if (runsBeforeTurns(parent, child)) return place;
  const early = earlyNodes(parent, child);
  const late = lateNode(parent, child);
  if (early.length === 0 && late === undefined) return place;
  return {
    ...place,
    repeats: place.repeats || isIterationStatement(parent, false),
    early: [...place.early, ...early],
    late: late === undefined ? place.late : [...place.late, late],
  };
}

/** Whether a child of a loop runs once, before its first turn: an initializer or iterated value. */
function runsBeforeTurns(parent: Node, child: Node): boolean {
  if (isForStatement(parent)) return parent.initializer === child;
  return isIteratingLoop(parent) && parent.expression === child;
}

function isIteratingLoop(node: Node): node is ForInStatement | ForOfStatement {
  return isForInStatement(node) || isForOfStatement(node);
}

/**
 * The node written before a child of a node that does not run before it: the branch that runs only
 * when the child does not, or the pattern that destructures the child's value.
 *
 * @param parent - The node.
 * @param child - The child of `parent` holding the code whose order is asked.
 * @returns The node, or undefined when all that is written before `child` runs before it.
 */
function lateNode(parent: Node, child: Node): Node | undefined {
  if (isIfStatement(parent) && parent.elseStatement === child) return parent.thenStatement;
  if (isConditionalExpression(parent) && parent.whenFalse === child) return parent.whenTrue;
  if (isVariableDeclaration(parent) || isBindingElement(parent)) {
    return parent.initializer === child ? parent.name : undefined;
  }
  return isDestructuringAssignment(parent) && parent.right === child ? parent.left : undefined;
}

/**
 * The nodes that can run before a child of a node although they are written after it: a loop runs
 * all it holds again on its next turn, a class evaluates every computed name before any static
 * initializer, a switch every clause's test before its default clause, and a destructuring its
 * source before the defaults of its pattern.
 *
 * @param parent - The node.
 * @param child - The child of `parent` holding the code whose order is asked.
 * @returns The nodes, which can hold `child` itself; empty when `parent` runs in source order.
 */
function earlyNodes(parent: Node, child: Node): readonly Node[] {
  if (isIterationStatement(parent, false) || isClassLikeDeclaration(parent)) return [parent];
  if (isCaseBlock(parent)) {
    return parent.clauses.flatMap((clause) => (isCaseClause(clause) ? [clause.expression] : []));
  }
  if (isVariableDeclaration(parent) || isBindingElement(parent)) {
    return parent.name === child && parent.initializer !== undefined ? [parent.initializer] : [];
  }
  return isDestructuringAssignment(parent) && parent.left === child ? [parent.right] : [];
}

/**
 * Whether a hazard point can run before a call acts. The hazard points leave out those inside a
 * nested function, so a call in one counts as preceded by some. Where the order is not told apart, a
 * point written before the call counts as running before it.
 *
 * @param placed - The call and its place.
 * @param hazards - The callback's hazard points.
 * @returns Whether some hazard point runs before the call, is the call, or has no fixed order with
 *   it.
 */
function hazardPrecedes(placed: PlacedCall, hazards: readonly Node[]): boolean {
  const { call, nested, early, late } = placed;
  if (nested) return true;
  return hazards.some((point) => {
    if (early.some((node) => holds(node, point))) return true;
    if (late.some((node) => holds(node, point))) return false;
    return point.pos < call.end && !runsAfterOperand(point, call);
  });
}

/**
 * Whether a hazard point acts only after a call inside it has run: an expression evaluates its
 * operands first, and a `for-of` or `for-in` loop the value it iterates. A pattern reads its source
 * before its defaults, so it does not run after a call in one.
 *
 * @param point - The hazard point.
 * @param call - The call.
 * @returns Whether `call` is inside `point` and runs before it acts; false when it is `point`.
 */
function runsAfterOperand(point: Node, call: CallExpression): boolean {
  if (point === call) return false;
  if (isIteratingLoop(point)) return holds(point.expression, call);
  const { parent } = point;
  if (isDestructuringAssignment(parent) && parent.left === point) return false;
  return isExpression(point) && holds(point, call);
}

function holds(outer: Node, inner: Node): boolean {
  return outer.pos <= inner.pos && inner.end <= outer.end;
}

// ---------------------------------------------------------------------------
// What a call names
// ---------------------------------------------------------------------------

/**
 * Whether a call has the arguments of an op that acts on one entity's row, each written out. An
 * optional call is left out: it is part of a chain that a replacement would have to keep.
 *
 * @param call - The call.
 * @param op - The op it invokes.
 * @returns Whether the call can be read as a call on a row.
 */
function takesRow(call: CallExpression, op: Op): boolean {
  return (
    ROW_ARG_COUNTS.get(op)?.includes(call.arguments.length) === true &&
    !call.arguments.some((arg) => isSpreadElement(arg)) &&
    (call.flags & NodeFlags.OptionalChain) === 0
  );
}

/**
 * The `const` binding an `each` call iterates.
 *
 * @param scope - The iteration call.
 * @param fn - Its callback.
 * @returns The binding's symbol, an import's followed to what it imports, or undefined when the call
 *   is a `query` or its storages argument names no `const`.
 * @throws When a declaration's source file is no longer available, or the compiler process has
 *   exited.
 */
async function iteratedConst(
  { checker, site }: RowCallScope,
  fn: InlineCallback,
): Promise<CheckerSymbol | undefined> {
  const call = fn.parent;
  const [storages] = isCallExpression(call) ? call.arguments : [];
  if (site.op !== "each" || storages === undefined) return undefined;
  const name = skipErased(storages);
  if (!isIdentifier(name)) return undefined;
  const symbol = await resolveSymbol(checker, name);
  const declarations = await declarationsOf(symbol);
  return declarations.length > 0 && declarations.every(isConstBinding) ? symbol : undefined;
}

function isConstBinding(declaration: Node): boolean {
  const owner = bindingOwner(declaration);
  return isVariableDeclaration(owner) && declarationKind(owner.parent) === "const";
}

/** Registers the nodes of something read from the syntax and gives its fact. */
type Register<T> = (table: NodeTable) => T;

/**
 * Builds a fact on top of another one's registration.
 *
 * @param read - The registration to run first; undefined when what it reads is not pinned.
 * @param build - Gives the fact from the first one, registering any further node it names.
 * @returns The registration of the built fact, or undefined when `read` is.
 */
function mapRead<T, U>(
  read: Register<T> | undefined,
  build: (value: T, table: NodeTable) => U,
): Register<U> | undefined {
  return read === undefined ? undefined : (table) => build(read(table), table);
}

/** What reading a callback's calls needs, and the files it consults. */
interface ReaderScope {
  readonly checker: Checker;
  readonly roots: PackageRoots;
  /** The consulted declaration files, which every read adds to. */
  readonly files: Set<string>;
  readonly view: CheckerSymbol | undefined;
  /** The symbol of the `const` binding the loop iterates; undefined when it names none. */
  readonly iterated: CheckerSymbol | undefined;
}

class RowCallReader {
  readonly #scope: ReaderScope;

  constructor(scope: ReaderScope) {
    this.#scope = scope;
  }

  /**
   * Reads a call as one on the current entity.
   *
   * @param candidate - The call, its op, and its place.
   * @returns The registration of its fact, or undefined when it acts on another entity or its types
   *   do not pin what it names.
   * @throws When a consulted declaration's source file is no longer available, or the compiler
   *   process has exited.
   */
  async read(candidate: Candidate): Promise<RowCallReading["register"] | undefined> {
    const { call, op, repeats, nested } = candidate;
    const [handle, entity, ...rest] = call.arguments;
    if (handle === undefined || entity === undefined) return undefined;
    if (!(await this.#isCurrentEntity(entity))) return undefined;
    const [form, operands, ndebugBound] = await Promise.all([
      this.#form(handle),
      this.#operands(op, rest),
      bindsNdebug(this.#scope.checker, call),
    ]);
    if (form === undefined || operands === undefined) return undefined;
    return (table, hazards) => [
      {
        node: table.register(call),
        form,
        handle: table.register(handle),
        context: statementContext(call),
        hazardBefore: hazardPrecedes(candidate, hazards),
        repeats,
        nested,
        ndebugBound,
        ...operands(table),
      },
    ];
  }

  async #isCurrentEntity(entity: Expression): Promise<boolean> {
    const { checker, view } = this.#scope;
    const access = skipErased(entity);
    return (
      isPropertyAccessExpression(access) &&
      access.questionDotToken === undefined &&
      access.name.text === "id" &&
      (await isViewReference(checker, view, skipErased(access.expression)))
    );
  }

  /**
   * The form of a call by its first argument.
   *
   * @param handle - The storage or world argument.
   * @returns The form, or undefined for a storage that is not the iterated `const` binding, and for
   *   a type that is neither.
   * @throws When a consulted declaration's source file is no longer available, or the compiler
   *   process has exited.
   */
  async #form(handle: Expression): Promise<RowForm | undefined> {
    const { checker, files, roots, iterated } = this.#scope;
    const name = skipErased(handle);
    if (iterated !== undefined && isIdentifier(name)) {
      if ((await resolveSymbol(checker, name)) === iterated) return "storage";
    }
    const type = await consultedType(checker, handle, files, roots);
    const brand = await consultedProperty(checker, type, "__brand", files);
    return stringLiteralValue(brand) === "World" ? "world" : undefined;
  }

  /**
   * Reads the arguments an op takes after the entity.
   *
   * @param op - The op.
   * @param args - The arguments, as many as an overload of `op` takes.
   * @returns Their registration, or undefined when the syntax or the types do not pin them.
   * @throws When a consulted declaration's source file is no longer available, or the compiler
   *   process has exited.
   */
  async #operands(
    op: Op,
    [first, second]: readonly Expression[],
  ): Promise<Register<RowOperands> | undefined> {
    if (op === "despawn") return () => ({ op });
    if (first === undefined) return undefined;
    switch (op) {
      case "has":
      case "hasAny":
        return await this.#presence(op, first);
      case "enable":
        return mapRead(await this.#component(first), (component, table) => ({
          op,
          component,
          values: second === undefined ? undefined : table.register(second),
        }));
      case "disable":
        return mapRead(await this.#component(first), (component) => ({ op, component }));
      case "get":
        return mapRead(await this.#field(first), (field) => ({ op, field }));
      case "set":
        return await this.#write(first, second);
      default:
        return undefined;
    }
  }

  async #presence(
    op: "has" | "hasAny",
    arg: Expression,
  ): Promise<Register<RowOperands> | undefined> {
    const list = skipErased(arg);
    const array = isArrayLiteralExpression(list);
    if (!array && op === "hasAny") return undefined;
    const elements = array ? list.elements : [arg];
    if (elements.length === 0 || elements.some((element) => isSpreadElement(element))) {
      return undefined;
    }
    const components = resolvedAll(
      await Promise.all(elements.map(async (element) => await this.#component(element))),
    );
    if (components === undefined) return undefined;
    return (table) => ({
      op,
      argument: array ? "array" : "component",
      components: components.map((component) => component(table)),
    });
  }

  /**
   * Reads the target and value of a `set`. A target written `C.f` is a field when `C` names a
   * component; otherwise, as for `components.Position`, it can itself name the component of a record.
   *
   * @param target - The field or component argument.
   * @param value - The value or record argument; undefined when the call passes none.
   * @returns Their registration, or undefined when neither form is pinned.
   * @throws When a consulted declaration's source file is no longer available, or the compiler
   *   process has exited.
   */
  async #write(
    target: Expression,
    value: Expression | undefined,
  ): Promise<Register<RowOperands> | undefined> {
    if (value === undefined) return undefined;
    const field = await this.#field(target);
    if (field !== undefined) {
      return (table) => ({
        op: "set",
        argument: "field",
        field: field(table),
        value: table.register(value),
      });
    }
    const entries = recordEntries(value);
    if (entries === undefined) return undefined;
    return mapRead(await this.#component(target), (component, table) => ({
      op: "set",
      argument: "record",
      component,
      entries: entries.map((entry) => ({ name: entry.name, value: table.register(entry.value) })),
    }));
  }

  async #field(arg: Expression): Promise<Register<RowField> | undefined> {
    const access = skipErased(arg);
    if (!isPropertyAccessExpression(access) || access.questionDotToken !== undefined) {
      return undefined;
    }
    return mapRead(await this.#component(access.expression), (component, table) => ({
      node: table.register(access),
      component,
      name: access.name.text,
    }));
  }

  async #component(expr: Expression): Promise<Register<RowComponent> | undefined> {
    const { checker, files, roots } = this.#scope;
    const type = await consultedType(checker, expr, files, roots);
    const name = await componentName(checker, type, files);
    return name === undefined ? undefined : (table) => ({ node: table.register(expr), name });
  }
}

/** A property of a record literal, its value not yet registered. */
interface Entry {
  readonly name: string;
  readonly value: Expression;
}

/**
 * The properties of a record written as a literal.
 *
 * @param record - The record argument.
 * @returns The properties in source order, or undefined when `record` is no object literal or holds
 *   anything but plain keys with values.
 */
function recordEntries(record: Expression): Entry[] | undefined {
  const literal = skipErased(record);
  if (!isObjectLiteralExpression(literal)) return undefined;
  return resolvedAll(literal.properties.map(recordEntry));
}

/**
 * One property of a record literal. A `__proto__` key is left out: written `__proto__: value`, it
 * sets the literal's prototype and adds no property.
 *
 * @param property - The property.
 * @returns Its key and value, or undefined for a spread, a computed or numeric key, a method, an
 *   accessor, and `__proto__`.
 */
function recordEntry(property: ObjectLiteralElementLike): Entry | undefined {
  if (!isPropertyAssignment(property) && !isShorthandPropertyAssignment(property)) return undefined;
  const { name } = property;
  if (!isIdentifier(name) && !isStringLiteral(name)) return undefined;
  if (name.text === "__proto__") return undefined;
  return {
    name: name.text,
    value: isPropertyAssignment(property) ? property.initializer : name,
  };
}
