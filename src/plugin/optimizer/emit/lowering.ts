/**
 * The view lowering of an inlined loop: what each view use of the callback body becomes once the
 * body runs as the row loop's body, and the locals the loop reads the storage through.
 *
 * Each lowering mirrors the view's accessors in `buildView` (`src/ecstatic/entity/each.ts`): the id
 * getter reads the entity array, an optional slot's getter tests the row's presence bit, a
 * required tag is `true`, and `fieldAccessorsFor` reads and writes a column at the bound row,
 * decoding and encoding booleans as 1/0. An alias holds its slot's presence, tested once at its
 * declaration, in place of the field record, whose accessors never test the bit again.
 */

import {
  type BinaryExpression,
  type Expression,
  getSynthesizedDeepClone,
  type Node,
  NodeFlags,
  type ParameterDeclaration,
  type PostfixUnaryExpression,
  type PrefixUnaryExpression,
  type Statement,
  SyntaxKind,
  type VariableDeclaration,
  type VariableDeclarationList,
} from "typescript/ast";
import { createIdentifier, createVariableDeclarationList } from "typescript/ast/factory";
import {
  isBinaryExpression,
  isBindingElement,
  isExpression,
  isNonNullExpression,
  isPostfixUnaryExpression,
  isPrefixUnaryExpression,
  isVariableDeclaration,
} from "typescript/ast/is";
import { visitNode } from "typescript/ast/visitor";

import { componentField, type Field, type ViewUse } from "../facts.js";
import { type NodeTable, tableNode } from "../nodes.js";
import type { Mode } from "../plan.js";
import { skipParens, skipWrappers } from "../syntax.js";
import { lowerAssign, lowerUpdate } from "./assign.js";
import type { Rule } from "./catalog.js";
import {
  binary,
  constStatement,
  debugGate,
  declaration,
  decodeField,
  elementAt,
  keyword,
  letStatement,
  member,
  negate,
  orUndefined,
  parenthesized,
  slotOf,
  undefinedValue,
  type Visit,
} from "./expressions.js";
import type { NameGenerator } from "./names.js";
import { destructure } from "./patterns.js";
import { descriptorLookup, localBase, type Presence } from "./presence.js";

/** One column the body touches: a field of a component, read through the component's record. */
interface Column {
  readonly comp: string;
  readonly record: string;
  readonly field: string;
  /** The hoisted local holding the column; undefined in realloc-safe mode. */
  readonly local: string | undefined;
}

function anyNode(_node: Node): _node is Node {
  return true;
}

/** The loop a {@link Lowering} lowers the body of, and where it records its names and rules. */
export interface LoopFrame {
  /** How the loop reads the components of its storage. */
  readonly presence: Presence;
  /** Whether the loop hoists the storage's arrays. */
  readonly mode: Mode;
  readonly names: NameGenerator;
  /** The loop's applied rules, which the lowerings add to. */
  readonly applied: Set<Rule>;
  /** The name of the local holding the storage. */
  readonly storage: string;
  /** The name of the row index. */
  readonly row: string;
  /** The runtime's `DEBUG` initializer. */
  readonly debug: Expression;
}

/**
 * The storage reads and view-use lowerings of one inlined loop. Besides the entry points the loop
 * itself calls, its public members are the row accessors the sibling lowerings of assignments,
 * patterns, and row calls build from.
 */
export class Lowering {
  /** Whether the loop hoists the storage's arrays. */
  readonly mode: Mode;
  /** The name of the local holding the storage. */
  readonly storage: string;
  /** The name of the row index. */
  readonly row: string;
  readonly #presence: Presence;
  readonly #names: NameGenerator;
  readonly #applied: Set<Rule>;
  readonly #uses = new Map<Node, ViewUse>();
  /** The components the storage lacks and another listed storage holds, by name. */
  readonly #absent = new Set<string>();
  /** The record local of each component the body touches, in the order its uses first name them. */
  readonly #records = new Map<string, string>();
  /**
   * The columns the body touches, keyed by component and field, in the order its uses first name
   * them.
   */
  readonly #columns = new Map<string, Column>();
  /** The local holding the storage's descriptor of each component a primitive takes, by name. */
  readonly #descriptors = new Map<string, string>();
  readonly #temps: string[] = [];
  #entities: string | undefined;
  #mask: string | undefined;
  readonly #debug: Expression;
  /** The local holding whether the runtime's `DEBUG` holds. */
  #debugHolds: string | undefined;

  /** @param frame - The loop. */
  constructor({ presence, mode, names, applied, storage, row, debug }: LoopFrame) {
    this.#presence = presence;
    this.mode = mode;
    this.#names = names;
    this.#applied = applied;
    this.storage = storage;
    this.row = row;
    this.#debug = debug;
  }

  /**
   * Records the use whose node `table` maps, so {@link Lowering.lower} lowers that node, and the
   * record and column of its field when the storage holds the component. Collecting the uses in
   * source order declares the records and columns in the order the body names them, whatever order
   * the lowerings later reach them in.
   *
   * @param table - The file's node table.
   * @param use - The view use.
   * @throws Error when `table` holds no node of the use.
   */
  collect(table: NodeTable, use: ViewUse): void {
    this.#uses.set(tableNode(table, use.node, "view use", anyNode), use);
    if (use.absent === true) this.#absent.add(use.comp);
    else if (use.kind !== "id" && use.field !== "") this.#column(use.comp, use.field);
  }

  /**
   * The view use of a node.
   *
   * @param node - A node of the body.
   * @returns The use whose node is `node`, or undefined when it is none.
   */
  useOf(node: Node): ViewUse | undefined {
    return this.#uses.get(node);
  }

  /**
   * The statements declaring, once per storage, what its presence tests read; the record of every
   * component the body touched, read through the storage's per-component alias; in hoisted mode
   * every touched column, the entity array, and the presence mask; the component descriptors the
   * row calls pass; whether the runtime's `DEBUG` holds, when a row call checks it; and the temps
   * the lowerings hold values in. Call it once the body is lowered.
   *
   * @returns The statements, in that order.
   */
  hoists(): Statement[] {
    const records = [...this.#records].map(([comp, name]) =>
      declaration(name, this.#presence.record(comp)),
    );
    const hoisted = [...this.#columns.values()].flatMap(({ comp, record, field, local }) =>
      local === undefined ? [] : [declaration(local, this.#presence.column(comp, record, field))],
    );
    for (const [name, array] of [
      [this.#entities, "entities"],
      [this.#mask, "mask"],
    ] as const) {
      if (name !== undefined) hoisted.push(declaration(name, this.#storageMember(array)));
    }
    const descriptors = [...this.#descriptors].map(([comp, name]) =>
      declaration(name, descriptorLookup(this.storage, comp)),
    );
    const debugLocal =
      this.#debugHolds === undefined ? [] : [declaration(this.#debugHolds, debugGate(this.#debug))];
    const statements = this.#presence.hoists();
    for (const declarations of [records, hoisted, descriptors, debugLocal]) {
      if (declarations.length > 0) statements.push(constStatement(declarations));
    }
    if (this.#temps.length > 0) {
      statements.push(letStatement(this.#temps.map((name) => declaration(name))));
    }
    return statements;
  }

  /**
   * The lowering of `node`, the node of `use`. A `destructure` use lowers with its declaration
   * list, through {@link Lowering.declarationList}.
   *
   * @param node - The node of the use.
   * @param use - The view use.
   * @param visit - Visits the parts of `node` the body evaluates.
   * @returns What `node` becomes.
   * @throws Error when the use has no lowering, `node` is not the node its kind spans, the
   *   component the loop reads has no field the use reads or writes, a use through an alias has no
   *   slot expression, or an alias binds no name.
   */
  lower(node: Node, use: ViewUse, visit: Visit): Node {
    switch (use.kind) {
      case "id":
        return this.idValue();
      case "field-read":
        return this.#fieldRead(slotOf(node, use), use);
      case "optional-read":
        return this.#optionalRead(slotOf(node, use), use);
      case "field-assign": {
        const assignment = narrow(node, isBinaryExpression, use);
        return this.#absent.has(use.comp)
          ? this.#absentAssign(assignment, use, visit)
          : lowerAssign(this, assignment, use, visit);
      }
      case "field-update":
        return lowerUpdate(this, narrow(node, isUpdateExpression, use), use);
      case "presence":
        this.noteSlot(use.comp, "presence-required", "presence-optional");
        return this.present(use, narrow(node, isExpression, use));
      case "compare":
        return this.#compare(narrow(node, isBinaryExpression, use), use);
      case "coalesce":
        return this.#coalesce(narrow(node, isBinaryExpression, use), use, visit);
      case "tag":
        return this.tagValue(use, narrow(node, isExpression, use));
      case "alias":
        if (isVariableDeclaration(node)) {
          this.note("alias");
          this.noteNonNull(node.initializer);
        }
        return this.aliasDeclaration(node, use);
      case "destructure":
        break;
    }
    throw noLowering(use);
  }

  /**
   * The lowering of a `const` or `let` declaration list some of whose declarations destructure the
   * view or a slot.
   *
   * @param list - A declaration list of the body.
   * @param visit - Visits the parts of the list the body evaluates.
   * @returns The list with each destructuring declaration replaced by the declarations binding its
   *   pattern, or undefined when no declaration of `list` destructures. The list is empty when
   *   each declaration's pattern is empty or nests only empty patterns, none on an optional slot.
   * @throws Error when a destructuring has no lowering, the component the loop reads has no field
   *   a pattern reads, or an alias in a pattern binds no name.
   */
  declarationList(list: VariableDeclarationList, visit: Visit): Node | undefined {
    const destructures = list.declarations.some((d) => this.#uses.get(d)?.kind === "destructure");
    if (!destructures) return undefined;
    const declarations = list.declarations.flatMap((node) => {
      const use = this.#uses.get(node);
      if (use?.kind === "destructure")
        return destructure({ lowering: this, site: "declaration", visit }, node, use);
      return [visitNode(node, visit, isVariableDeclaration)];
    });
    const flags: NodeFlags = list.flags & (NodeFlags.Let | NodeFlags.Const | NodeFlags.Using);
    return createVariableDeclarationList(declarations, flags);
  }

  /**
   * The declarations binding the pattern of a callback parameter that destructures the view.
   *
   * @param parameter - The callback's view parameter.
   * @param visit - Visits the defaults the pattern evaluates.
   * @returns The declarations, in pattern order and none for an empty pattern, or undefined when
   *   the parameter does not destructure the view.
   * @throws Error when the destructuring has no lowering, the component the loop reads has no
   *   field the pattern reads, or an alias in the pattern binds no name.
   */
  parameterBindings(
    parameter: ParameterDeclaration,
    visit: Visit,
  ): VariableDeclaration[] | undefined {
    const use = this.#uses.get(parameter.name);
    if (use === undefined) return undefined;
    return destructure({ lowering: this, site: "parameter", visit }, parameter.name, use);
  }

  /**
   * The id of the row, as the id getter reads it from the entity array.
   *
   * @returns `entities[i]`.
   */
  idValue(): Expression {
    this.note("entity-id");
    return this.atRow(this.#entityArray());
  }

  /**
   * The value of a tag.
   *
   * @param use - The tag use.
   * @param slot - The slot expression of the use, read when the use goes through an alias.
   * @returns `true` for a required tag, `(void 0)` for one the storage lacks, and otherwise
   *   `(present ? true : undefined)`.
   * @throws Error when the use goes through an alias with no slot expression.
   */
  tagValue(use: ViewUse, slot: Expression | undefined): Expression {
    if (this.#absent.has(use.comp)) return this.#absentValue();
    this.noteSlot(use.comp, "required-tag", "optional-tag");
    const isTrue = keyword(SyntaxKind.TrueKeyword);
    return this.isOptional(use.comp) ? orUndefined(this.present(use, slot), isTrue) : isTrue;
  }

  /**
   * The declaration of a slot alias, which holds the slot's presence.
   *
   * @param node - The alias's `const` declaration or pattern element.
   * @param use - The alias use.
   * @returns `name = present`.
   * @throws Error when `node` binds no name.
   */
  aliasDeclaration(node: Node, use: ViewUse): VariableDeclaration {
    if ((isVariableDeclaration(node) || isBindingElement(node)) && node.name !== undefined) {
      return declaration(node.name, this.present(use, node.initializer));
    }
    throw new Error(`emit: the alias of ${use.comp} binds no name`);
  }

  /**
   * Records a rule the loop applies.
   *
   * @param rule - The rule.
   */
  note(rule: Rule): void {
    this.#applied.add(rule);
  }

  /**
   * Records the rule of an access to a component, by whether its slot can read as `undefined` on a
   * visited row. An access to a component the storage lacks applies neither: its lowering records
   * its own rule.
   *
   * @param component - The component's name.
   * @param required - The rule when the slot is always present.
   * @param optional - The rule when the slot can read as `undefined`.
   */
  noteSlot(component: string, required: Rule, optional: Rule): void {
    if (this.#absent.has(component)) return;
    this.note(this.isOptional(component) ? optional : required);
  }

  /**
   * Records the non-null-asserted slot rule when a slot expression is `e.C!`.
   *
   * @param slot - The slot expression of a field use or an alias.
   */
  noteNonNull(slot: Expression | undefined): void {
    if (slot !== undefined && isNonNullExpression(skipParens(slot))) this.note("non-null-slot");
  }

  /**
   * Whether the slot of a use is enabled at the row, as the optional slot getter tests it.
   *
   * @param use - The view use.
   * @param slot - The slot expression of the use, read when the use goes through an alias.
   * @returns `true` for a component {@link Lowering.isOptional} does not hold for; the alias, whose
   *   declaration holds the presence it tested, for a use through one; `false` for a component the
   *   storage lacks; and otherwise the loop's test of the component on the row.
   * @throws Error when the use goes through an alias with no slot expression.
   */
  present(use: ViewUse, slot: Expression | undefined): Expression {
    if (use.alias) {
      if (slot === undefined) throw new Error(`emit: the alias use of ${use.comp} has no slot`);
      return getSynthesizedDeepClone(skipWrappers(slot));
    }
    if (this.#absent.has(use.comp)) {
      this.note("absent-presence");
      return keyword(SyntaxKind.FalseKeyword);
    }
    if (!this.isOptional(use.comp)) return keyword(SyntaxKind.TrueKeyword);
    return this.#presence.test(use.comp, this.rowMask());
  }

  /**
   * The presence bits of the optional components enabled on the row.
   *
   * @returns `mask[i]`.
   */
  rowMask(): Expression {
    return this.atRow(this.#maskArray());
  }

  /**
   * The column of the field of a use, guarded by its slot's presence.
   *
   * @param use - The view use.
   * @param slot - The slot expression of the use.
   * @returns The column; for an optional component `(present ? column : undefined)`, and for one
   *   the storage lacks `(void 0)`, which throw a TypeError when indexed without the slot, as
   *   reading a field of the view's `undefined` does.
   * @throws Error when the use goes through an alias with no slot expression.
   */
  guardedColumn(use: ViewUse, slot: Expression | undefined): Expression {
    // A component the storage lacks is none of its optionals, so it takes no presence test.
    if (!this.#presence.isOptional(use.comp)) return this.columnArray(use);
    return orUndefined(this.present(use, slot), this.columnArray(use));
  }

  /**
   * The field of a use read from a column at the row.
   *
   * @param use - The view use.
   * @param array - The column.
   * @returns The element, decoded for a boolean field.
   * @throws Error when the component has no such field.
   */
  read(use: ViewUse, array: Expression): Expression {
    const element = this.atRow(array);
    return decodeField(this.field(use), element);
  }

  /**
   * An array's element at the row.
   *
   * @param array - The array.
   * @returns `array[i]`.
   */
  atRow(array: Expression): Expression {
    return elementAt(array, createIdentifier(this.row));
  }

  /**
   * The column of the field of a use. Reaching the column of a relation's data field records that
   * rule.
   *
   * @param use - The view use.
   * @returns The hoisted column, in realloc-safe mode the record's current one, or `(void 0)` for a
   *   component the storage lacks.
   */
  columnArray(use: ViewUse): Expression {
    if (this.#absent.has(use.comp)) {
      this.note("absent-field");
      return parenthesized(undefinedValue());
    }
    if (this.#presence.component(use.comp)?.relation === true) this.note("relation-data-field");
    return this.columnOf(use.comp, use.field);
  }

  /**
   * A column of a component, a relation's `target` included.
   *
   * @param comp - The component's name.
   * @param field - The field's name.
   * @returns The hoisted column, or in realloc-safe mode the record's current one.
   */
  columnOf(comp: string, field: string): Expression {
    const column = this.#column(comp, field);
    return column.local === undefined
      ? member(createIdentifier(column.record), column.field)
      : createIdentifier(column.local);
  }

  /**
   * The storage's own descriptor of a component, which an archetype never replaces, so both modes
   * look it up once per pass.
   *
   * @param comp - The component's name.
   * @returns The local holding it.
   */
  descriptorOf(comp: string): Expression {
    return createIdentifier(this.#componentLocal(this.#descriptors, comp, "Component"));
  }

  /**
   * Whether the runtime's `DEBUG` holds, read once per pass: a read of the `NDEBUG` global on every
   * row can cost more than the runtime call a row call replaces.
   *
   * @returns The local holding it.
   */
  debugHolds(): Expression {
    this.#debugHolds ??= this.#names.local("debug");
    return createIdentifier(this.#debugHolds);
  }

  /**
   * Whether the slot of a component can read as `undefined` on a visited row.
   *
   * @param comp - The component's name.
   * @returns Whether it is an optional of the storage's shape, one the storage lacks and another
   *   listed storage holds, or one of the components a query's target names.
   */
  isOptional(comp: string): boolean {
    return this.#absent.has(comp) || this.#presence.isOptional(comp);
  }

  /**
   * Whether the storage lacks a component that another listed storage holds.
   *
   * @param comp - The component's name.
   * @returns Whether the storage lacks it, in which case {@link Lowering.isOptional} holds too.
   */
  isAbsent(comp: string): boolean {
    return this.#absent.has(comp);
  }

  /**
   * The field a use reads or writes.
   *
   * @param use - The view use.
   * @returns The field of the component the loop reads. A field of a component the storage lacks
   *   has no column, and is one that needs no decoding.
   * @throws Error when that component is unknown or has no such field.
   */
  field(use: ViewUse): Field {
    if (this.#absent.has(use.comp)) return { name: use.field, kind: "number" };
    const component = this.#presence.component(use.comp);
    const field = component === undefined ? undefined : componentField(component, use.field);
    if (field === undefined) {
      throw new Error(`emit: the shape has no field ${use.comp}.${use.field}`);
    }
    return field;
  }

  /**
   * A fresh local a lowering holds a value in, declared once per pass.
   *
   * @param base - The name the local is named after.
   * @returns Its name.
   */
  temp(base: string): string {
    const name = this.#names.local(base);
    this.#temps.push(name);
    return name;
  }

  #fieldRead(slot: Expression, use: ViewUse): Expression {
    this.noteSlot(use.comp, "read-required-field", "read-optional-field");
    this.noteNonNull(slot);
    if (this.field(use).kind === "boolean") this.note("read-boolean-field");
    return this.read(use, this.guardedColumn(use, slot));
  }

  /** The value of a component the storage lacks, parenthesized so any operator can take it. */
  #absentValue(): Expression {
    this.note("absent-presence");
    return parenthesized(undefinedValue());
  }

  /**
   * An assignment to a field of a component the storage lacks, which throws where the runtime's
   * does: after the right-hand side runs for `=`, and before it for a compound or logical form.
   *
   * @param node - The assignment.
   * @param use - The field-assign use.
   * @param visit - Visits the right-hand side.
   * @returns `(void 0)[i] = right`, with the operator of `node`.
   * @throws Error when the left-hand side is no member access.
   */
  #absentAssign(node: BinaryExpression, use: ViewUse, visit: Visit): Expression {
    const { left, operatorToken, right } = node;
    this.noteNonNull(slotOf(left, use));
    const target = this.atRow(this.columnArray(use));
    return binary(target, operatorToken.kind, visitNode(right, visit, isExpression));
  }

  #optionalRead(slot: Expression, use: ViewUse): Expression {
    if (this.#absent.has(use.comp)) return this.#absentValue();
    const read = this.read(use, this.columnArray(use));
    if (!this.isOptional(use.comp)) return read;
    this.note("optional-chain-read");
    return orUndefined(this.present(use, slot), read);
  }

  /**
   * A slot coalesced in a test position, where the record is truthy and `undefined` falsy.
   *
   * @param node - The `??` expression.
   * @param use - The coalesce use.
   * @param visit - Visits the right-hand side.
   * @returns `(present || right)`.
   */
  #coalesce(node: BinaryExpression, use: ViewUse, visit: Visit): Expression {
    this.noteSlot(use.comp, "coalesce-required", "coalesce-optional");
    const right = visitNode(node.right, visit, isExpression);
    return parenthesized(binary(this.present(use, node.left), SyntaxKind.BarBarToken, right));
  }

  /**
   * A comparison of a slot with `null` or `undefined`: the slot is the field record or
   * `undefined`, never `null`.
   *
   * @param node - The comparison.
   * @param use - The compare use.
   * @returns A constant for a strict comparison with `null`, else the slot's presence or its
   *   negation.
   * @throws Error when `use` names no slot operand.
   */
  #compare(node: BinaryExpression, use: ViewUse): Expression {
    const [slot, other] = compareOperands(node, use);
    const operator = node.operatorToken.kind;
    const strict =
      operator === SyntaxKind.EqualsEqualsEqualsToken ||
      operator === SyntaxKind.ExclamationEqualsEqualsToken;
    if (strict && skipWrappers(other).kind === SyntaxKind.NullKeyword) {
      const equal = operator === SyntaxKind.EqualsEqualsEqualsToken;
      this.note(equal ? "compare-null-strict-equal" : "compare-null-strict-not-equal");
      return keyword(equal ? SyntaxKind.FalseKeyword : SyntaxKind.TrueKeyword);
    }
    this.noteSlot(use.comp, "presence-required", "presence-optional");
    const present = this.present(use, slot);
    if (
      operator === SyntaxKind.EqualsEqualsEqualsToken ||
      operator === SyntaxKind.EqualsEqualsToken
    ) {
      return parenthesized(negate(present));
    }
    return present;
  }

  #entityArray(): Expression {
    if (this.mode === "realloc-safe") return this.#storageMember("entities");
    this.#entities ??= this.#names.local("entities");
    return createIdentifier(this.#entities);
  }

  #maskArray(): Expression {
    if (this.mode === "realloc-safe") return this.#storageMember("mask");
    this.#mask ??= this.#names.local("mask");
    return createIdentifier(this.#mask);
  }

  #column(comp: string, field: string): Column {
    const key = `${comp}\u0000${field}`;
    let column = this.#columns.get(key);
    if (column === undefined) {
      const record = this.#componentLocal(this.#records, comp, "Record");
      const base = localBase(field, "Column");
      const local = this.mode === "hoisted" ? this.#names.local(base) : undefined;
      column = { comp, record, field, local };
      this.#columns.set(key, column);
    }
    return column;
  }

  #componentLocal(
    locals: Map<string, string>,
    comp: string,
    suffix: "Record" | "Component",
  ): string {
    let local = locals.get(comp);
    if (local === undefined) {
      local = this.#names.local(localBase(comp, suffix));
      locals.set(comp, local);
    }
    return local;
  }

  #storageMember(name: string): Expression {
    return member(createIdentifier(this.storage), name);
  }
}

function isUpdateExpression(node: Node): node is PrefixUnaryExpression | PostfixUnaryExpression {
  return isPrefixUnaryExpression(node) || isPostfixUnaryExpression(node);
}

/**
 * Narrows the node of a use to the kind the use spans.
 *
 * @param node - The node of the use.
 * @param test - The kind the use spans.
 * @param use - The view use.
 * @returns `node`.
 * @throws Error when `node` fails `test`.
 */
function narrow<T extends Node>(node: Node, test: (node: Node) => node is T, use: ViewUse): T {
  if (!test(node)) throw noLowering(use);
  return node;
}

function noLowering(use: ViewUse): Error {
  return new Error(
    `emit: the view use of ${use.comp}.${use.field}, kind ${use.kind}, has no lowering`,
  );
}

/**
 * The operands of a nullish comparison, the slot first, by the side analysis recorded.
 *
 * @param node - The comparison.
 * @param use - The compare use of `node`.
 * @returns The slot operand, then the `null` or `undefined` it is compared with.
 * @throws Error when `use` names no slot operand.
 */
function compareOperands(node: BinaryExpression, use: ViewUse): [Expression, Expression] {
  if (use.slotOperand === undefined) {
    throw new Error(`emit: the compare use of ${use.comp} names no slot operand`);
  }
  return use.slotOperand === "left" ? [node.left, node.right] : [node.right, node.left];
}
