/**
 * How a loop reads whether a row holds a component, and the component's record and columns.
 *
 * The one storage of an `each` has a shape known at build time, so {@link ShapePresence} knows which
 * components are optional and their bits. The storages of a `query` differ: a component can be
 * required in one, optional in another, and absent from a third, so {@link StoragePresence} reads
 * into locals, once per storage, what the storage holds.
 */

import { type Expression, type Statement, SyntaxKind } from "typescript/ast";
import { createIdentifier } from "typescript/ast/factory";

import {
  type ArchShape,
  type Component,
  optionalBit,
  optionalComponent,
  type QueryComponent,
  shapeComponent,
} from "../facts.js";
import type { Rule } from "./catalog.js";
import {
  binary,
  call,
  conditional,
  constStatement,
  declaration,
  decode,
  IDENTIFIER_NAME,
  maskBits,
  member,
  numeric,
  orUndefined,
  parenthesized,
  string,
  undefinedValue,
} from "./expressions.js";
import type { NameGenerator } from "./names.js";

/** How a loop reads the components of the storage it iterates. */
export interface Presence {
  /** The base name of every local the reads declared. */
  readonly baseNames: readonly string[];
  /**
   * The component a slot reads.
   *
   * @param comp - The component's name.
   * @returns The component, or `undefined` when the loop's storages hold none of that name.
   */
  component(comp: string): Component | undefined;
  /**
   * Whether the slot of a component can read as `undefined` on a visited row.
   *
   * @param comp - The component's name.
   * @returns Whether {@link Presence.test} must be read before the component's columns.
   */
  isOptional(comp: string): boolean;
  /**
   * The test of an optional component on a row, as the view's getter tests it.
   *
   * @param comp - The component's name, one {@link Presence.isOptional} holds for.
   * @param rowMask - Reads the presence bits of the row.
   * @returns The parenthesized test.
   */
  test(comp: string, rowMask: () => Expression): Expression;
  /**
   * The record holding a component's columns, which a storage never replaces.
   *
   * @param comp - The component's name.
   * @returns The record, or an expression giving `undefined` in a storage without the component.
   */
  record(comp: string): Expression;
  /**
   * A column read ahead of the rows, in a storage that may lack the component.
   *
   * @param comp - The component's name.
   * @param record - The name of the local holding the component's record.
   * @param field - The field's name.
   * @returns The column, or an expression giving `undefined` in a storage without the component.
   */
  column(comp: string, record: string, field: string): Expression;
  /**
   * The statements declaring the locals the tests and records read, to run before them. Call it once
   * the body is lowered and every record is built.
   *
   * @returns The statements.
   */
  hoists(): Statement[];
}

/**
 * The name a local of a component or a field is named after.
 *
 * @param name - The component's or field's name.
 * @param suffix - What the local holds.
 * @returns `<name><suffix>` when `name` is an identifier, else the suffix in lowercase.
 */
export function localBase(name: string, suffix: "Record" | "Component" | "Column" | "Bit"): string {
  return IDENTIFIER_NAME.test(name) ? `${name}${suffix}` : suffix.toLowerCase();
}

/**
 * A storage's own descriptor of a component.
 *
 * @param storage - The name of the storage local.
 * @param comp - The component's name.
 * @returns `storage.componentByName.get("<comp>")`, `undefined` in a storage without the component.
 */
export function descriptorLookup(storage: string, comp: string): Expression {
  const byName = member(createIdentifier(storage), "componentByName");
  return call(member(byName, "get"), [string(comp)]);
}

/**
 * The presence bits of some optional components of a shape, as the mask of a row holds them.
 *
 * @param shape - The shape.
 * @param comps - The components' names, each an optional of the shape; order is irrelevant and
 *   duplicates collapse into one bit.
 * @returns Their combined bits, as an unsigned literal.
 */
export function presenceBits(shape: ArchShape, comps: readonly string[]): Expression {
  let bits = 0;
  for (const comp of comps) bits |= optionalBit(shape, comp) ?? 0;
  return numeric(String(bits >>> 0));
}

/** Reads the components of a storage whose shape is known at build time. */
export class ShapePresence implements Presence {
  readonly baseNames: readonly string[] = [];
  readonly #shape: ArchShape;
  readonly #storage: string;

  /**
   * @param shape - The storage's shape.
   * @param storage - The name of the storage local.
   */
  constructor(shape: ArchShape, storage: string) {
    this.#shape = shape;
    this.#storage = storage;
  }

  component(comp: string): Component | undefined {
    return shapeComponent(this.#shape, comp);
  }

  isOptional(comp: string): boolean {
    return optionalComponent(this.#shape, comp) !== undefined;
  }

  test(comp: string, rowMask: () => Expression): Expression {
    return decode(maskBits(rowMask(), presenceBits(this.#shape, [comp])));
  }

  record(comp: string): Expression {
    return member(createIdentifier(this.#storage), comp);
  }

  column(_comp: string, record: string, field: string): Expression {
    return member(createIdentifier(record), field);
  }

  hoists(): Statement[] {
    return [];
  }
}

/** What a {@link StoragePresence} is built from, and where it records its names and rules. */
export interface StoragePresenceParts {
  /** The components the query's target names on its `all` and `any` axes. */
  readonly components: readonly QueryComponent[];
  /** The name of the storage local. */
  readonly storage: string;
  readonly names: NameGenerator;
  readonly applied: Set<Rule>;
}

/**
 * Reads the components of each storage a query visits, as that storage holds them.
 *
 * A storage requires a component when it holds the descriptor but no bit for it. Every slot is
 * optional, as a storage can lack an `any` component, and the callback can disable an `all` component
 * on the row it visits. A storage's alias `storage[name]` also reaches the storage's own fields, so
 * the record of an `any` component is taken only from a storage that holds its descriptor.
 */
export class StoragePresence implements Presence {
  readonly baseNames: string[] = [];
  readonly #parts: StoragePresenceParts;
  /** The local holding the storage's descriptor of each component tested, by name. */
  readonly #descriptors = new Map<string, string>();
  /** The local holding each tested component's bit, 0 where it is required or absent, by name. */
  readonly #bits = new Map<string, string>();

  /** @param parts - The target's components, the storage local, and the names and rules. */
  constructor(parts: StoragePresenceParts) {
    this.#parts = parts;
  }

  component(comp: string): QueryComponent | undefined {
    return this.#parts.components.find(({ name }) => name === comp);
  }

  isOptional(comp: string): boolean {
    return this.component(comp) !== undefined;
  }

  test(comp: string, rowMask: () => Expression): Expression {
    this.#parts.applied.add("storage-presence");
    const bit = this.#local(this.#bits, comp, "Bit");
    const unmasked = binary(
      createIdentifier(bit),
      SyntaxKind.EqualsEqualsEqualsToken,
      numeric("0"),
    );
    const enabled = decode(maskBits(rowMask(), createIdentifier(bit)));
    return this.#mayLack(comp)
      ? conditional(unmasked, this.#held(comp), enabled)
      : parenthesized(binary(unmasked, SyntaxKind.BarBarToken, enabled));
  }

  record(comp: string): Expression {
    const alias = member(createIdentifier(this.#parts.storage), comp);
    return this.#mayLack(comp) ? orUndefined(this.#held(comp), alias) : alias;
  }

  column(comp: string, record: string, field: string): Expression {
    const column = member(createIdentifier(record), field);
    return this.#mayLack(comp) ? orUndefined(this.#held(comp), column) : column;
  }

  hoists(): Statement[] {
    const { storage } = this.#parts;
    // A bit is looked up by descriptor, so building the lookups can add descriptor locals.
    const bits = [...this.#bits].map(([comp, local]) => declaration(local, this.#bitOf(comp)));
    const descriptors = [...this.#descriptors].map(([comp, local]) =>
      declaration(local, descriptorLookup(storage, comp)),
    );
    return [descriptors, bits].filter((list) => list.length > 0).map(constStatement);
  }

  /** Whether a storage the target matches can lack a component: only `all` pins it in each. */
  #mayLack(comp: string): boolean {
    return this.component(comp)?.axis !== "all";
  }

  /**
   * Whether the storage holds a component, required or optional.
   *
   * @param comp - The component's name.
   * @returns `<descriptor> !== undefined`.
   */
  #held(comp: string): Expression {
    return binary(
      this.#descriptor(comp),
      SyntaxKind.ExclamationEqualsEqualsToken,
      undefinedValue(),
    );
  }

  /**
   * The bit a storage keeps a component under.
   *
   * @param comp - The component's name.
   * @returns `storage.optionalBitLookup.get(<descriptor>) ?? 0`, whose lookup of an absent
   *   component's `undefined` finds nothing.
   */
  #bitOf(comp: string): Expression {
    const lookup = member(createIdentifier(this.#parts.storage), "optionalBitLookup");
    const bit = call(member(lookup, "get"), [this.#descriptor(comp)]);
    return binary(bit, SyntaxKind.QuestionQuestionToken, numeric("0"));
  }

  #descriptor(comp: string): Expression {
    return createIdentifier(this.#local(this.#descriptors, comp, "Component"));
  }

  #local(locals: Map<string, string>, comp: string, suffix: "Component" | "Bit"): string {
    let local = locals.get(comp);
    if (local === undefined) {
      const base = localBase(comp, suffix);
      this.baseNames.push(base);
      local = this.#parts.names.unique(base);
      locals.set(comp, local);
    }
    return local;
  }
}
