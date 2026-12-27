/**
 * The rewrite of the calls a callback makes on the loop's current entity: each acts on the row index
 * instead of resolving the entity's id again.
 *
 * Every rewrite evaluates the call's world, components, and values once into temps, in the order
 * written, then acts on the row. Where the row may not be what the call names, a test picks between
 * that and the original runtime call, rebuilt from the temps. The runtime call runs when the world is
 * not the iterated storage's, or, under `DEBUG`, a component is not the storage's descriptor of the
 * name its type gives.
 */

import { type CallExpression, type Expression, type Node, SyntaxKind } from "typescript/ast";
import { createIdentifier, createPrefixUnaryExpression } from "typescript/ast/factory";
import { isCallExpression, isExpression } from "typescript/ast/is";
import { visitNode } from "typescript/ast/visitor";

import type { ArchShape, Field, NamedComponent, NodeID, RowCall } from "../facts.js";
import { type NodeTable, tableNode } from "../nodes.js";
import type { PlannedRowCall } from "../plan.js";
import {
  arrayLiteral,
  assignTo,
  binary,
  call,
  commaList,
  conditional,
  debugGated,
  decode,
  decodeField,
  encodeField,
  isDefinedLiteral,
  isValueUsed,
  isZero,
  keepName,
  maskBits,
  member,
  namespaceCall,
  negate,
  parenthesized,
  recordLiteral,
  string,
  undefinedValue,
  unlessUndefined,
  type Visit,
} from "./expressions.js";
import type { Lowering } from "./lowering.js";
import { presenceBits } from "./presence.js";

/** What the rewrites of one loop's row calls are built from. */
export interface RowCallParts {
  readonly table: NodeTable;
  /** The calls the plan rewrites; undefined when there is none. */
  readonly planned: readonly PlannedRowCall[] | undefined;
  readonly lowering: Lowering;
  /** The shape of the iterated storage. */
  readonly shape: ArchShape;
  /** The name of the file's namespace import of the internal entry. */
  readonly namespace: string;
}

/** A component argument held in a temp. */
interface HeldComponent {
  /** The name its type gives. */
  readonly name: string;
  readonly local: string;
}

/** A value held in a temp, and the column it is written to. */
interface HeldValue {
  readonly field: Field;
  readonly local: string;
  /** Whether the column keeps its element when the value is `undefined`. */
  readonly skipsUndefined: boolean;
}

/** The two ways a call can act, once its operands are held. */
interface Branches {
  /** The components the call names, each checked against the storage's under `DEBUG`. */
  readonly components: readonly HeldComponent[];
  /** The arguments of the runtime call past the entity, read from the temps. */
  readonly args: readonly Expression[];
  /** The access to the row. */
  readonly row: Expression;
}

/** Holds the operands of one call in temps, in the order they are evaluated. */
class Operands {
  /** The assignments of the temps, in order. */
  readonly steps: Expression[] = [];
  readonly #parts: RowCallParts;
  readonly #visit: Visit;

  constructor(parts: RowCallParts, visit: Visit) {
    this.#parts = parts;
    this.#visit = visit;
  }

  /**
   * Evaluates an operand of the call into a fresh temp, after the ones held before it.
   *
   * @param base - The name the temp is named after.
   * @param id - The operand's node.
   * @param name - The key of the record the operand is written under, which names an anonymous
   *   function or class; empty for an argument of the call.
   * @returns The temp's name.
   * @throws Error when the operand is not in the node table, is no expression, or uses the view in a
   *   way that has no lowering.
   */
  hold(base: string, id: NodeID, name = ""): string {
    const { table, lowering } = this.#parts;
    const operand = tableNode(table, id, `row call ${base}`, isExpression);
    const local = lowering.temp(base);
    const value = visitNode(operand, this.#visit, isExpression);
    this.steps.push(assignTo(createIdentifier(local), keepName(value, name)));
    return local;
  }

  /**
   * Evaluates a component argument into a fresh temp.
   *
   * @param component - The component's node and the name its type gives.
   * @returns The held component.
   * @throws Error as {@link Operands.hold} does.
   */
  component({ node, name }: NamedComponent): HeldComponent {
    return { name, local: this.hold("component", node) };
  }
}

/** Rewrites the planned row calls of one loop. */
export class RowCalls {
  readonly #parts: RowCallParts;
  readonly #lowering: Lowering;
  readonly #planned: ReadonlyMap<Node, PlannedRowCall>;

  /**
   * @param parts - The loop's planned calls, its lowering, and what its checks are built from.
   * @throws Error when a planned call is not in the node table or is no call.
   */
  constructor(parts: RowCallParts) {
    this.#parts = parts;
    this.#lowering = parts.lowering;
    this.#planned = new Map(
      parts.planned?.map((planned) => [
        tableNode(parts.table, planned.call.node, "row call", isCallExpression),
        planned,
      ]),
    );
  }

  /**
   * The rewrite of a planned row call.
   *
   * @param node - A node of the body.
   * @param visit - Visits the operands of the call.
   * @returns `(<temps>, <runtime call needed> ? <runtime call> : <row access>)`; undefined when
   *   `node` is no planned call.
   * @throws Error when an operand of the call is not in the node table or has no lowering, the plan
   *   names no column for a field, or the call has no storage, world, or entity argument.
   */
  lower(node: Node, visit: Visit): Expression | undefined {
    const planned = this.#planned.get(node);
    if (planned === undefined || !isCallExpression(node)) return undefined;
    const operands = new Operands(this.#parts, visit);
    const world =
      planned.call.form === "world" ? operands.hold("world", planned.call.handle) : undefined;
    if (world !== undefined) this.#lowering.note("row-world-form");
    const { components, args, row } = this.#branches(planned, operands, isValueUsed(node));
    const test = this.#runtimeTest(world, components);
    const runtime = runtimeCall(node, world, args, visit);
    return commaList(...operands.steps, conditional(test, runtime, row));
  }

  /**
   * The branches of a call, by op.
   *
   * @param planned - The call and the columns it reads or writes.
   * @param operands - Holds the operands of the call.
   * @param valueUsed - Whether the code around the call reads its value.
   * @returns The branches.
   * @throws Error when an operand of the call is not in the node table or has no lowering, or the
   *   plan names no column for a field.
   */
  #branches(
    { call: site, fields }: PlannedRowCall,
    operands: Operands,
    valueUsed: boolean,
  ): Branches {
    switch (site.op) {
      case "has":
      case "hasAny":
        return this.#presence(site, operands);
      case "enable":
      case "disable":
        return this.#toggle(site, operands);
      case "get":
        return this.#get(site, fields, operands);
      default:
        return this.#set(site, fields, operands, valueUsed);
    }
  }

  /**
   * When the runtime call must run: the world is another than the storage's, or, under `DEBUG`, a
   * component is not the storage's own of its name.
   *
   * @param world - The temp holding the world of the world form; undefined in the storage form.
   * @param components - The components the call names, at least one.
   * @returns The test.
   */
  #runtimeTest(world: string | undefined, components: readonly HeldComponent[]): Expression {
    const { namespace } = this.#parts;
    const storage = (): Expression => createIdentifier(this.#lowering.storage);
    const foreign = components.map(({ name, local }) =>
      negate(
        namespaceCall(namespace, "isStorageComponent", [
          storage(),
          string(name),
          createIdentifier(local),
        ]),
      ),
    );
    const mismatch = anyOf(foreign);
    const check = debugGated(
      this.#lowering.debugHolds(),
      foreign.length > 1 ? parenthesized(mismatch) : mismatch,
    );
    if (world === undefined) return check;
    const elsewhere = binary(
      createIdentifier(world),
      SyntaxKind.ExclamationEqualsEqualsToken,
      member(storage(), "world"),
    );
    return anyOf([elsewhere, parenthesized(check)]);
  }

  /**
   * The presence test of `has` and `hasAny` (`src/ecstatic/entity/has.ts`), on the row's mask.
   *
   * @param site - The call.
   * @param operands - Holds the components.
   * @returns The branches, the row's being `((mask[i] & bits) !== 0)` for one component or for
   *   `hasAny`, and `((~mask[i] & bits) === 0)` for `has` with an array.
   * @throws Error when a component is not in the node table or has no lowering.
   */
  #presence(site: Extract<RowCall, { op: "has" | "hasAny" }>, operands: Operands): Branches {
    const lowering = this.#lowering;
    const components = site.components.map((component) => operands.component(component));
    const held = components.map(({ local }) => createIdentifier(local));
    const bits = presenceBits(
      this.#parts.shape,
      components.map(({ name }) => name),
    );
    if (site.argument === "component") {
      lowering.note("row-has");
      return { components, args: held, row: decode(maskBits(lowering.rowMask(), bits)) };
    }
    const args = [arrayLiteral(held)];
    if (site.op === "hasAny") {
      lowering.note("row-has-any");
      return { components, args, row: decode(maskBits(lowering.rowMask(), bits)) };
    }
    lowering.note("row-has-array");
    const missing = createPrefixUnaryExpression(SyntaxKind.TildeToken, lowering.rowMask());
    return { components, args, row: isZero(maskBits(missing, bits)) };
  }

  /**
   * The mask write of `enable` and `disable` (`src/ecstatic/entity/optional.ts`), through the
   * runtime's single-row primitives, `enableOne` and `disableOne`. The primitive takes the storage's
   * own descriptor, so the call acts on it with the descriptor check stripped too. Neither primitive
   * rejects a relation, which the check leaves to the runtime call.
   *
   * @param site - The call.
   * @param operands - Holds the component and the values.
   * @returns The branches.
   * @throws Error when an operand is not in the node table or has no lowering.
   */
  #toggle(site: Extract<RowCall, { op: "enable" | "disable" }>, operands: Operands): Branches {
    const component = operands.component(site.component);
    const own = this.#lowering.descriptorOf(component.name);
    const held = createIdentifier(component.local);
    if (site.op === "disable") {
      this.#lowering.note("row-disable");
      return { components: [component], args: [held], row: this.#rowOp("disableOne", [own]) };
    }
    if (site.values === undefined) {
      this.#lowering.note("row-enable");
      return { components: [component], args: [held], row: this.#rowOp("enableOne", [own]) };
    }
    this.#lowering.note("row-enable-values");
    const values = operands.hold("values", site.values);
    return {
      components: [component],
      args: [held, createIdentifier(values)],
      row: this.#rowOp("enableOne", [own, createIdentifier(values)]),
    };
  }

  /**
   * The column read of `get` (`src/ecstatic/entity/access.ts`), which decodes a boolean field.
   *
   * @param site - The call.
   * @param fields - The column read.
   * @param operands - Holds the component.
   * @returns The branches.
   * @throws Error when the component is not in the node table or has no lowering, or the plan names
   *   no column.
   */
  #get(
    site: Extract<RowCall, { op: "get" }>,
    fields: readonly Field[],
    operands: Operands,
  ): Branches {
    const component = operands.component(site.field.component);
    this.#lowering.noteSlot(component.name, "row-get-required", "row-get-optional");
    const field = fieldAt(fields, 0);
    const element = this.#element(component, field);
    const read = decodeField(field, element);
    return {
      components: [component],
      args: [member(createIdentifier(component.local), field.name)],
      row: this.#whenEnabled(component, read),
    };
  }

  /**
   * The column writes of `set` (`src/ecstatic/entity/access.ts`), which run once every value is
   * evaluated. A record writes the last value of a key it names twice, and skips one that is
   * `undefined`; an empty one never tests that the component is enabled.
   *
   * @param site - The call.
   * @param fields - The columns written, one per value.
   * @param operands - Holds the component and the values.
   * @param valueUsed - Whether the code around the call reads its value.
   * @returns The branches, the row's yielding `undefined` when `valueUsed`.
   * @throws Error when an operand is not in the node table or has no lowering, or the plan names no
   *   column for a value.
   */
  #set(
    site: Extract<RowCall, { op: "set" }>,
    fields: readonly Field[],
    operands: Operands,
    valueUsed: boolean,
  ): Branches {
    const record = site.argument === "record";
    const component = operands.component(record ? site.component : site.field.component);
    if (record) this.#lowering.note("row-set-record");
    else this.#lowering.noteSlot(component.name, "row-set-required", "row-set-optional");
    const held = new Map<string, HeldValue>();
    for (const [index, { value }] of (record ? site.entries : [site]).entries()) {
      const field = fieldAt(fields, index);
      const local = operands.hold("value", value, record ? field.name : "");
      const written = tableNode(this.#parts.table, value, "row call value", isExpression);
      held.set(field.name, { field, local, skipsUndefined: record && !isDefinedLiteral(written) });
    }
    const values = [...held].map(([name, { local }]) => [name, createIdentifier(local)] as const);
    const args = record
      ? [createIdentifier(component.local), recordLiteral(values)]
      : values.flatMap(([name, value]) => [member(createIdentifier(component.local), name), value]);
    return { components: [component], args, row: this.#writeRow(component, held, valueUsed) };
  }

  /**
   * The column writes of a `set`, behind the check that the component is enabled on the row. The
   * check runs even when every value is `undefined`, as the runtime's does.
   *
   * @param component - The component written.
   * @param held - The value written to each column, by field name.
   * @param valueUsed - Whether the code around the call reads its value.
   * @returns The writes in order, yielding `undefined` when `valueUsed`; `undefined` alone, with no
   *   check, when `held` is empty.
   */
  #writeRow(
    component: HeldComponent,
    held: ReadonlyMap<string, HeldValue>,
    valueUsed: boolean,
  ): Expression {
    const writes = [...held.values()].map(({ field, local, skipsUndefined }) => {
      const stored = encodeField(field, createIdentifier(local));
      const write = assignTo(this.#element(component, field), stored);
      return skipsUndefined ? unlessUndefined(local, write) : write;
    });
    const last = valueUsed ? undefinedValue() : writes.pop();
    if (last === undefined || held.size === 0) return undefinedValue();
    return this.#whenEnabled(component, commaList(...writes, last));
  }

  /**
   * An access to a component's column behind the `DEBUG` check of `resolveFieldColumn`
   * (`src/ecstatic/entity/access.ts`) that an optional component is enabled on the row.
   *
   * @param component - The component accessed.
   * @param access - The access.
   * @returns `(<debugHolds> && (mask[i] & bit) === 0 ? <throw> : access)`, or `access` alone
   *   for a required component.
   */
  #whenEnabled({ name }: HeldComponent, access: Expression): Expression {
    const lowering = this.#lowering;
    if (!lowering.isOptional(name)) return access;
    const { namespace, shape } = this.#parts;
    const bit = maskBits(lowering.rowMask(), presenceBits(shape, [name]));
    const disabled = debugGated(lowering.debugHolds(), isZero(bit));
    return conditional(
      disabled,
      namespaceCall(namespace, "throwNotEnabled", [string(name)]),
      access,
    );
  }

  #element({ name }: HeldComponent, field: Field): Expression {
    return this.#lowering.atRow(this.#lowering.columnOf(name, field.name));
  }

  /**
   * A call of a runtime primitive that acts on a row of a storage.
   *
   * @param name - The primitive.
   * @param args - Its arguments past the row.
   * @returns `<namespace>.name(storage, i, ...args)`.
   */
  #rowOp(name: string, args: readonly Expression[]): Expression {
    const { storage, row } = this.#lowering;
    return namespaceCall(this.#parts.namespace, name, [
      createIdentifier(storage),
      createIdentifier(row),
      ...args,
    ]);
  }
}

/**
 * The runtime call of a row call, its operands read from their temps.
 *
 * @param node - The call as written.
 * @param world - The temp holding the world of the world form; undefined in the storage form, whose
 *   storage is a `const` the call reads again.
 * @param args - The arguments past the entity.
 * @param visit - Visits the callee, the storage, and the entity.
 * @returns `op(handle, id, ...args)`.
 * @throws Error when the call has no storage, world, or entity argument.
 */
function runtimeCall(
  node: CallExpression,
  world: string | undefined,
  args: readonly Expression[],
  visit: Visit,
): Expression {
  const [handle, entity] = node.arguments;
  if (handle === undefined || entity === undefined) {
    throw new Error("emit: the row call has no storage, world, or entity argument");
  }
  const target =
    world === undefined ? visitNode(handle, visit, isExpression) : createIdentifier(world);
  return call(visitNode(node.expression, visit, isExpression), [
    target,
    visitNode(entity, visit, isExpression),
    ...args,
  ]);
}

/**
 * The column the plan names for a value of a call.
 *
 * @param fields - The columns of the call.
 * @param index - The value's position.
 * @returns The column's field.
 * @throws Error when the plan names none.
 */
function fieldAt(fields: readonly Field[], index: number): Field {
  const field = fields[index];
  if (field === undefined) throw new Error(`emit: the row call has no column at ${index}`);
  return field;
}

/**
 * Tests joined by `||`, in order.
 *
 * @param tests - The tests, at least one.
 * @returns `first || ... || last`.
 */
function anyOf(tests: readonly Expression[]): Expression {
  return tests.reduce((all, test) => binary(all, SyntaxKind.BarBarToken, test));
}
