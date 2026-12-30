/**
 * Finds the ecstatic calls inside an iteration callback that act on the loop's current entity, and
 * reads what each one names off its syntax and static types.
 */

import {
  type CallExpression,
  type Expression,
  type Node,
  type ObjectLiteralElementLike,
} from "typescript/ast";
import {
  isArrayLiteralExpression,
  isCallExpression,
  isIdentifier,
  isObjectLiteralExpression,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isShorthandPropertyAssignment,
  isSpreadElement,
  isStringLiteral,
  isVariableDeclaration,
} from "typescript/ast/is";

import { type Checker, type CheckerSymbol, declarationsOf, resolveSymbol } from "../compiler.js";
import type { NamedComponent, Op, RowCall, RowField, RowOperands, Site } from "../facts.js";
import type { NodeTable } from "../nodes.js";
import { declarationKind, type InlineCallback, isTypeOnly, skipErased } from "../syntax.js";
import { stringLiteralValue } from "./checker-fields.js";
import { consultedType } from "./consulted.js";
import { forEachDeferred, forEachEvaluated, isNestedFunction } from "./evaluated.js";
import { bindsNdebug } from "./hazard.js";
import { refersTo } from "./roles.js";
import { hasDroppableCallee, type PackageRoots, recognize } from "./roots.js";
import { resolvedAll } from "./shape.js";
import { consultedProperty, pinnedComponentName } from "./type-declarations.js";
import { bindingOwner } from "./type-sources.js";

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
   * @returns The calls in source order.
   */
  readonly register: (table: NodeTable) => RowCall[];
}

/** An op that acts on one entity's row. */
type RowOp = RowOperands["op"];

/** The argument counts the overloads of each op that acts on one entity's row accept. */
const ROW_ARG_COUNTS: Readonly<Record<RowOp, readonly number[]>> = {
  has: [3],
  hasAny: [3],
  enable: [3, 4],
  disable: [3],
  get: [3],
  set: [4],
};

/** Whether `op` acts on one entity's row. */
function isRowOp(op: Op): op is RowOp {
  return Object.hasOwn(ROW_ARG_COUNTS, op);
}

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
  const onRow: Candidate[] = placed.flatMap((place, i) => {
    const callee = recognized[i];
    return callee?.root === site.root && isRowOp(callee.op) && takesRow(place.call, callee.op)
      ? [{ ...place, op: callee.op }]
      : [];
  });
  const droppable = await Promise.all(
    onRow.map(async ({ call }) => await hasDroppableCallee(checker, call)),
  );
  const candidates = onRow.filter((_, i) => droppable[i] === true);
  const view = await scope.view;
  const files = new Set<string>();
  const iterated =
    view === undefined || candidates.length === 0 ? [] : await iteratedConsts(scope, fn);
  const reader = new RowCallReader({ checker, roots, files, view, iterated });
  const registrations = await Promise.all(
    candidates.map(async (candidate) => await reader.read(candidate)),
  );
  return {
    despawnCalls: recognized.filter((callee) => callee !== undefined && DESPAWNS.has(callee.op))
      .length,
    declarationFiles: [...files].toSorted(),
    register: (table) =>
      registrations.flatMap((register) => (register === undefined ? [] : [register(table)])),
  };
}

// ---------------------------------------------------------------------------
// Where a call runs
// ---------------------------------------------------------------------------

interface PlacedCall {
  readonly call: CallExpression;
  /** Whether it runs only when a nested function is called or an instance is built. */
  readonly nested: boolean;
}

/** A call of one of the ops that act on a row, of the iteration call's copy of the package. */
interface Candidate extends PlacedCall {
  readonly op: RowOp;
}

/**
 * Lists the calls a callback holds, nested functions included.
 *
 * @param fn - The callback.
 * @returns The calls in source order, an outer call before those in its arguments.
 */
function placedCalls(fn: InlineCallback): PlacedCall[] {
  const calls: PlacedCall[] = [];
  const walk = (node: Node, nested: boolean): void => {
    if (isCallExpression(node)) calls.push({ call: node, nested });
    if (isNestedFunction(node)) {
      node.forEachChild((child) => {
        if (!isTypeOnly(child)) walk(child, true);
      });
      return;
    }
    forEachEvaluated(node, (child) => {
      walk(child, nested);
    });
    forEachDeferred(node, (part) => {
      walk(part, true);
    });
  };
  for (const part of [...fn.parameters, fn.body]) {
    walk(part, false);
  }
  // A member's decorators and computed name are walked before the rest of it.
  return calls.toSorted((a, b) => a.call.pos - b.call.pos);
}

// ---------------------------------------------------------------------------
// What a call names
// ---------------------------------------------------------------------------

/**
 * Whether a call has the arguments of an op that acts on one entity's row, each written out.
 *
 * @param call - The call.
 * @param op - The op it invokes.
 * @returns Whether the call can be read as a call on a row.
 */
function takesRow(call: CallExpression, op: RowOp): boolean {
  return (
    ROW_ARG_COUNTS[op].includes(call.arguments.length) &&
    !call.arguments.some((arg) => isSpreadElement(arg))
  );
}

/**
 * The `const` binding of each storage an `each` call lists.
 *
 * @param scope - The iteration call.
 * @param fn - Its callback.
 * @returns One entry per element of an array literal, or one for any other storages argument: the
 *   binding's symbol, or undefined for an expression that names no `const`. Empty for a `query`.
 * @throws When a declaration's source file is no longer available, or the compiler process has
 *   exited.
 */
async function iteratedConsts(
  { checker, site }: RowCallScope,
  fn: InlineCallback,
): Promise<(CheckerSymbol | undefined)[]> {
  const call = fn.parent;
  const [storages] = isCallExpression(call) ? call.arguments : [];
  if (site.op !== "each" || storages === undefined) return [];
  const listed = isArrayLiteralExpression(storages) ? storages.elements : [storages];
  return await Promise.all(listed.map(async (storage) => await constBinding(checker, storage)));
}

/**
 * The `const` binding an expression names.
 *
 * @param checker - Checker of the program holding `expr`.
 * @param expr - The expression.
 * @returns The binding's symbol, an import's followed to what it imports, or undefined when `expr`
 *   names no `const`.
 * @throws When a declaration's source file is no longer available, or the compiler process has
 *   exited.
 */
async function constBinding(
  checker: Checker,
  expr: Expression,
): Promise<CheckerSymbol | undefined> {
  const name = skipErased(expr);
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
  /** The symbol of the `const` binding of each listed storage; undefined for one that names none. */
  readonly iterated: readonly (CheckerSymbol | undefined)[];
}

/** What the first argument of a call names. */
type Handle = Pick<RowCall, "form" | "elements">;

class RowCallReader {
  readonly #scope: ReaderScope;

  constructor(scope: ReaderScope) {
    this.#scope = scope;
  }

  /**
   * Reads a call as one on the current entity.
   *
   * @param candidate - The call, its op, and whether it is nested.
   * @returns The registration of its fact, or undefined when it acts on another entity or its types
   *   do not pin what it names.
   * @throws When a consulted declaration's source file is no longer available, or the compiler
   *   process has exited.
   */
  async read({ call, op, nested }: Candidate): Promise<Register<RowCall> | undefined> {
    const [handle, entity, ...rest] = call.arguments;
    if (handle === undefined || entity === undefined) return undefined;
    if (!(await this.#isCurrentEntity(entity))) return undefined;
    const [named, operands, ndebugBound] = await Promise.all([
      this.#handle(handle),
      this.#operands(op, rest),
      bindsNdebug(this.#scope.checker, call),
    ]);
    if (named === undefined || operands === undefined) return undefined;
    return (table) => ({
      node: table.register(call),
      ...named,
      handle: table.register(handle),
      nested,
      ndebugBound,
      ...operands(table),
    });
  }

  async #isCurrentEntity(entity: Expression): Promise<boolean> {
    const { checker, view } = this.#scope;
    const access = skipErased(entity);
    return (
      isPropertyAccessExpression(access) &&
      access.questionDotToken === undefined &&
      access.name.text === "id" &&
      (await refersTo(checker, view, skipErased(access.expression)))
    );
  }

  /**
   * What the first argument of a call names.
   *
   * @param handle - The storage or world argument.
   * @returns The form with the listed storages it names, or undefined for a storage that is no listed
   *   `const` binding, and for a type that is neither.
   * @throws When a consulted declaration's source file is no longer available, or the compiler
   *   process has exited.
   */
  async #handle(handle: Expression): Promise<Handle | undefined> {
    const { checker, files, roots, iterated } = this.#scope;
    // Consulted for a storage too: another module can export the iterated one under this name.
    const [type, matches] = await Promise.all([
      consultedType(checker, handle, files, roots),
      Promise.all(
        iterated.map(async (symbol) => await refersTo(checker, symbol, skipErased(handle))),
      ),
    ]);
    const elements = matches.flatMap((isNamed, i) => (isNamed ? [i] : []));
    if (elements.length > 0) return { form: "storage", elements };
    const brand = await consultedProperty(checker, type, "__brand", files);
    return stringLiteralValue(brand) === "World" ? { form: "world", elements: [] } : undefined;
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
    op: RowOp,
    [first, second]: readonly Expression[],
  ): Promise<Register<RowOperands> | undefined> {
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
        return op satisfies never;
    }
  }

  async #presence(
    op: "has" | "hasAny",
    arg: Expression,
  ): Promise<Register<RowOperands> | undefined> {
    const list = skipErased(arg);
    if (!isArrayLiteralExpression(list)) {
      if (op === "hasAny") return undefined;
      return mapRead(await this.#component(arg), (component) => ({
        op,
        argument: "component",
        components: [component],
      }));
    }
    const { elements } = list;
    if (elements.length === 0 || elements.some((element) => isSpreadElement(element))) {
      return undefined;
    }
    const components = resolvedAll(
      await Promise.all(elements.map(async (element) => await this.#component(element))),
    );
    if (components === undefined) return undefined;
    return (table) => ({
      op,
      argument: "array",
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
    return mapRead(await this.#component(access.expression), (component) => ({
      component,
      name: access.name.text,
    }));
  }

  async #component(expr: Expression): Promise<Register<NamedComponent> | undefined> {
    const { checker, files, roots } = this.#scope;
    const name = await pinnedComponentName(checker, expr, files, roots);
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
