import { type Expression, type NodeArray, SyntaxKind, type TypeNode } from "typescript/ast";
import {
  isArrayLiteralExpression,
  isParenthesizedTypeNode,
  isPropertySignatureDeclaration,
  isSpreadElement,
  isUnionTypeNode,
} from "typescript/ast/is";

import {
  apparentType,
  baseConstraint,
  baseTypeOfLiteral,
  type Checker,
  type CheckerSymbol,
  declarationsOf,
  indexValueTypes,
  intersectionMembers,
  isArrayLike,
  nonNullableType,
  propertiesOfType,
  propertyOfType,
  requiredTupleElements,
  type Type,
  typeAtLocation,
  typeOfSymbol,
  unionMembers,
} from "../compiler.js";
import {
  type ArchShape,
  type Component,
  type Field,
  type FieldKind,
  type Reason,
  shapeKey,
} from "../facts.js";
import {
  isAnyOrUnknown,
  isBooleanType,
  isNever,
  isNullishOrVoid,
  isNumberType,
  isObjectType,
  isOpenType,
  isOptionalSymbol,
  isSymbolKeyed,
  symbolName,
} from "./checker-fields.js";
import { consultedType } from "./consulted.js";
import type { PackageRoots } from "./roots.js";
import {
  componentName,
  consultDeclarations,
  consultedProperty,
  consultTypeDeclarations,
} from "./type-declarations.js";

/** What an `each` call's storages argument says about the archetypes it iterates. */
export interface ShapeResolution {
  /** One shape for a single storage, one per element for an array literal; empty when unresolved. */
  readonly shapes: readonly ArchShape[];
  /** Why the shapes are not known statically; undefined when they resolved. */
  readonly reason: Reason | undefined;
  /** The declaration files resolution consulted, resolved or not, sorted and without duplicates. */
  readonly declarationFiles: readonly string[];
}

/**
 * Reads the archetype shapes of an `each` call's storages argument off its static type: one shape
 * for a storage, one per element for an array literal of storages. A storage whose type does not pin
 * its shape is `SHAPE_UNRESOLVED`; storages that cannot be unrolled are `STORAGES_DYNAMIC`.
 *
 * @param checker - Checker of the program holding `storages`.
 * @param storages - The call's storages argument.
 * @param roots - The package roots, whose runtime files resolution consults but does not follow.
 * @returns The shapes or the reason they did not resolve, with the declaration files consulted.
 * @throws When a consulted declaration's source file is no longer available, or the compiler
 *   process has exited.
 */
export async function resolveShapes(
  checker: Checker,
  storages: Expression,
  roots: PackageRoots,
): Promise<ShapeResolution> {
  const resolver = new ShapeResolver(checker, roots);
  const shapes = await resolver.argumentShapes(storages);
  const declarationFiles = [...resolver.files].toSorted();
  if (typeof shapes === "string") return { shapes: [], reason: shapes, declarationFiles };
  return { shapes, reason: undefined, declarationFiles };
}

/** The components of the two axes of a `query` target that a view can read. */
export interface TargetAxes {
  readonly all: readonly Component[];
  readonly any: readonly Component[];
}

/** What a `query` target's static type says about the components it names. */
export interface TargetResolution {
  /** The components of each axis, in axis order; undefined when the type does not pin them. */
  readonly axes: TargetAxes | undefined;
  /** The declaration files resolution consulted, resolved or not, sorted and without duplicates. */
  readonly declarationFiles: readonly string[];
}

/**
 * Reads the components of a `query` call's target argument off its static type: a component tuple is
 * the `all` axis, and any other type holds each axis as a property. The `none` axis is not read.
 *
 * @param checker - Checker of the program holding `target`.
 * @param target - The call's target argument.
 * @param roots - The package roots, whose runtime files resolution consults but does not follow.
 * @returns The components of each axis, or undefined in their place when the type does not pin
 *   them, with the declaration files consulted.
 * @throws When a consulted declaration's source file is no longer available, or the compiler process
 *   has exited.
 */
export async function resolveTargetAxes(
  checker: Checker,
  target: Expression,
  roots: PackageRoots,
): Promise<TargetResolution> {
  const resolver = new ShapeResolver(checker, roots);
  const axes = await resolver.targetAxes(target);
  return { axes, declarationFiles: [...resolver.files].toSorted() };
}

/** What one storage expression's static type says about the archetype it holds. */
export interface StorageShape {
  /** The shape; undefined when the type does not pin one. */
  readonly shape: ArchShape | undefined;
  /** The declaration files resolution consulted, resolved or not, sorted and without duplicates. */
  readonly declarationFiles: readonly string[];
}

/**
 * Reads the archetype shape of a single storage expression off its static type, as the target of
 * a `spawn` names one.
 *
 * @param checker - Checker of the program holding `storage`.
 * @param storage - The storage expression.
 * @param roots - The package roots, whose runtime files resolution consults but does not follow.
 * @returns The shape, or undefined in its place when the type does not pin one, with the
 *   declaration files consulted.
 * @throws When a consulted declaration's source file is no longer available, or the compiler
 *   process has exited.
 */
export async function resolveStorageShape(
  checker: Checker,
  storage: Expression,
  roots: PackageRoots,
): Promise<StorageShape> {
  const resolver = new ShapeResolver(checker, roots);
  const shape = await resolver.storageShape(storage);
  return { shape, declarationFiles: [...resolver.files].toSorted() };
}

/**
 * Whether a type annotation is a union with `undefined` among its members.
 *
 * @param type - The annotation; undefined when there is none.
 * @returns Whether `type`, its parentheses skipped, is a union naming `undefined`.
 */
function joinsUndefined(type: TypeNode | undefined): boolean {
  let node = type;
  while (node !== undefined && isParenthesizedTypeNode(node)) node = node.type;
  return (
    node !== undefined &&
    isUnionTypeNode(node) &&
    node.types.some((member) => member.kind === SyntaxKind.UndefinedKeyword)
  );
}

/**
 * The column kind a value type pins. The runtime picks a column from the field's default, so a type
 * admitting defaults of different kinds pins none.
 *
 * @param checker - Checker that produced `type`.
 * @param type - The value type of a field, or a member of one.
 * @returns `"boolean"` or `"number"`, a branded one included, both stored in numeric columns;
 *   `"plain"`, stored in a plain array, for any other closed type and for a union with `null` or
 *   `undefined`, which only a reference holds; undefined for `any`, `unknown`, `never`, a union of
 *   several kinds, and an open type whose constraint pins no kind.
 * @throws When the compiler process has exited.
 */
async function fieldKind(checker: Checker, type: Type): Promise<FieldKind | undefined> {
  const base = await baseTypeOfLiteral(checker, type);
  if (isAnyOrUnknown(base) || isNever(base)) return undefined;
  if (isBooleanType(base)) return "boolean";
  if (isNumberType(base)) return "number";
  if (isOpenType(base)) {
    const constraint = await baseConstraint(checker, base);
    return constraint === undefined ? undefined : await fieldKind(checker, constraint);
  }
  const members = await unionMembers(base);
  if (members !== undefined) {
    if (members.some((member) => isNullishOrVoid(member))) return "plain";
    return sharedKind(await fieldKinds(checker, members));
  }
  const parts = await intersectionMembers(base);
  if (parts === undefined) return "plain";
  const kinds = await fieldKinds(checker, parts);
  return kinds.find((kind) => kind === "number" || kind === "boolean") ?? sharedKind(kinds);
}

async function fieldKinds(
  checker: Checker,
  types: readonly Type[],
): Promise<(FieldKind | undefined)[]> {
  return await Promise.all(types.map(async (type) => await fieldKind(checker, type)));
}

/**
 * The one kind every item of a list holds.
 *
 * @param kinds - The kinds, undefined where a type pins none.
 * @returns The kind, or undefined when two items differ or any of them is undefined.
 */
function sharedKind(kinds: readonly (FieldKind | undefined)[]): FieldKind | undefined {
  const [first, ...rest] = kinds;
  return rest.every((kind) => kind === first) ? first : undefined;
}

/**
 * The items of a list resolved one by one, when every one resolved.
 *
 * @param items - Each item, undefined where it did not resolve.
 * @returns The items, or undefined when any of them did not resolve.
 */
export function resolvedAll<T>(items: readonly (T | undefined)[]): T[] | undefined {
  const resolved: T[] = [];
  for (const item of items) {
    if (item === undefined) return undefined;
    resolved.push(item);
  }
  return resolved;
}

class ShapeResolver {
  readonly files = new Set<string>();
  readonly #checker: Checker;
  readonly #roots: PackageRoots;

  constructor(checker: Checker, roots: PackageRoots) {
    this.#checker = checker;
    this.#roots = roots;
  }

  /**
   * The shapes a storages argument iterates.
   *
   * @param arg - The storages argument: a storage or an array literal of storages.
   * @returns One shape per storage, or the reason they are not known statically.
   * @throws When a consulted declaration's source file is no longer available, or the compiler
   *   process has exited.
   */
  async argumentShapes(arg: Expression): Promise<readonly ArchShape[] | Reason> {
    if (isArrayLiteralExpression(arg)) return await this.#elementShapes(arg.elements);
    const type = await consultedType(this.#checker, arg, this.files, this.#roots);
    const shape = await this.#storageShape(type);
    if (shape !== undefined) return [shape];
    // `any` is assignable to an array, so it must not read as a storages list.
    if (!isAnyOrUnknown(type) && (await isArrayLike(this.#checker, type))) {
      return "STORAGES_DYNAMIC";
    }
    return "SHAPE_UNRESOLVED";
  }

  /**
   * The shape of one storage expression.
   *
   * @param storage - A storage expression.
   * @returns The shape, or undefined when its type does not pin one.
   * @throws When a consulted declaration's source file is no longer available, or the compiler
   *   process has exited.
   */
  async storageShape(storage: Expression): Promise<ArchShape | undefined> {
    return await this.#storageShape(
      await consultedType(this.#checker, storage, this.files, this.#roots),
    );
  }

  /**
   * The components of a `query` target's `all` and `any` axes. A type parameter resolves through its
   * constraint; a union does not resolve, since its members can name different components.
   *
   * @param target - The target argument.
   * @returns The components of each axis, `any` empty when the type has no such axis, or undefined
   *   when the type does not pin them.
   * @throws When a consulted declaration's source file is no longer available, or the compiler
   *   process has exited.
   */
  async targetAxes(target: Expression): Promise<TargetAxes | undefined> {
    const type = await apparentType(
      this.#checker,
      await consultedType(this.#checker, target, this.files, this.#roots),
    );
    if ((await unionMembers(type)) !== undefined) return undefined;
    const listed = await this.#tupleComponents(type);
    if (listed !== undefined) return { all: listed, any: [] };
    const [all, any] = await Promise.all([this.#componentList(type, "all"), this.#anyAxis(type)]);
    return all === undefined || any === undefined ? undefined : { all, any };
  }

  async #anyAxis(target: Type): Promise<readonly Component[] | undefined> {
    const axis = await this.#property(target, "any");
    if (axis === undefined) return [];
    // The axis is declared optional, so its type can include undefined.
    return await this.#tupleComponents(await nonNullableType(this.#checker, axis));
  }

  /**
   * Resolves every element of an array literal of storages. One element that does not resolve
   * leaves the storages dynamic, and so does a spread, whose element count is not known statically
   * even when its element type resolves.
   *
   * @param elements - The array literal's elements.
   * @returns One shape per element, or `STORAGES_DYNAMIC`.
   * @throws When a consulted declaration's source file is no longer available, or the compiler
   *   process has exited.
   */
  async #elementShapes(elements: NodeArray<Expression>): Promise<readonly ArchShape[] | Reason> {
    if (elements.some((element) => isSpreadElement(element))) return "STORAGES_DYNAMIC";
    const shapes = await Promise.all(
      elements.map(async (element) => await this.storageShape(element)),
    );
    return resolvedAll(shapes) ?? "STORAGES_DYNAMIC";
  }

  /**
   * The shape of the archetype a storage type carries. A type parameter resolves through its
   * constraint; a union resolves only when every member has the same shape, since the view would
   * otherwise differ per member.
   *
   * @param storageType - A storage's static type.
   * @returns The shape, or undefined when the type does not pin one.
   * @throws When a consulted declaration's source file is no longer available, or the compiler
   *   process has exited.
   */
  async #storageShape(storageType: Type): Promise<ArchShape | undefined> {
    const type = await apparentType(this.#checker, storageType);
    if (isAnyOrUnknown(type)) return undefined;
    const members = await unionMembers(type);
    if (members !== undefined) return await this.#unionShape(members);
    const archetype = await this.#property(type, "archetype");
    return archetype === undefined ? undefined : await this.#archetypeShape(archetype);
  }

  async #unionShape(members: readonly Type[]): Promise<ArchShape | undefined> {
    const shapes = await Promise.all(
      members.map(async (member) => await this.#storageShape(member)),
    );
    const [first, ...rest] = resolvedAll(shapes) ?? [];
    if (first === undefined) return undefined;
    const key = shapeKey(first);
    return rest.every((shape) => shapeKey(shape) === key) ? first : undefined;
  }

  async #archetypeShape(archetype: Type): Promise<ArchShape | undefined> {
    const [, required, optional] = await Promise.all([
      consultTypeDeclarations(archetype, this.files),
      this.#componentList(archetype, "components"),
      this.#componentList(archetype, "optionals"),
    ]);
    if (required === undefined || optional === undefined) return undefined;
    return { required, optional };
  }

  /**
   * Reads the component tuple held in a property.
   *
   * @param type - An archetype descriptor type, or a `query` target's.
   * @param name - The property holding the tuple.
   * @returns The components in order, or undefined when `type` has no such property or the tuple
   *   does not pin them.
   * @throws When a consulted declaration's source file is no longer available, or the compiler
   *   process has exited.
   */
  async #componentList(type: Type, name: string): Promise<readonly Component[] | undefined> {
    const tuple = await this.#property(type, name);
    return tuple === undefined ? undefined : await this.#tupleComponents(tuple);
  }

  /**
   * Reads a component tuple. Only a tuple of required elements pins the runtime component list: an
   * optional, rest, or variadic element types view slots the storage may not have, and among an
   * archetype's optionals it shifts every later presence bit.
   *
   * @param tuple - The type to read.
   * @returns The components in order, or undefined when `tuple` is no tuple or does not pin them.
   * @throws When a consulted declaration's source file is no longer available, or the compiler
   *   process has exited.
   */
  async #tupleComponents(tuple: Type): Promise<readonly Component[] | undefined> {
    const elements = await requiredTupleElements(this.#checker, tuple);
    if (elements === undefined) return undefined;
    const components = await Promise.all(
      elements.map(async (element) => await this.#component(element)),
    );
    return resolvedAll(components);
  }

  /**
   * Reads a component type: its name from `__ecstatic_name`, which must be a single string literal,
   * and its fields. A relation's fields come from its relation meta, which never lists `target`.
   *
   * A union does not resolve, even of components that share a name: its fields type lists only the
   * fields every member has.
   *
   * @param type - A component descriptor type.
   * @returns The component, or undefined when its type does not pin its name or fields.
   * @throws When a consulted declaration's source file is no longer available, or the compiler
   *   process has exited.
   */
  async #component(type: Type): Promise<Component | undefined> {
    if ((await unionMembers(await apparentType(this.#checker, type))) !== undefined) {
      return undefined;
    }
    const [name, relationMeta, componentMeta] = await Promise.all([
      componentName(this.#checker, type, this.files),
      this.#property(type, "__ecstatic_relation_meta"),
      this.#property(type, "__ecstatic_component_meta"),
    ]);
    const meta = relationMeta ?? componentMeta;
    if (name === undefined || meta === undefined) return undefined;
    // The component meta is declared optional, so its type includes undefined.
    const fieldsType = await this.#property(await nonNullableType(this.#checker, meta), "fields");
    if (fieldsType === undefined) return undefined;
    const fields = await this.#fields(fieldsType);
    if (fields === undefined) return undefined;
    return { name, fields, relation: relationMeta !== undefined };
  }

  /**
   * Lists the properties of a component's fields type in declaration order. A symbol-keyed
   * property is no field: the runtime enumerates only string keys.
   *
   * @param type - A component's fields type.
   * @returns The fields, each with its column kind, or undefined when the type admits fields it
   *   does not list, a field is optional, so the component can lack it, or a field's type pins no
   *   kind.
   * @throws When a consulted declaration's source file is no longer available, or the compiler
   *   process has exited.
   */
  async #fields(type: Type): Promise<Field[] | undefined> {
    if (!(await this.#listsEveryField(type))) return undefined;
    const properties = (await propertiesOfType(this.#checker, type)).filter(
      (property) => !isSymbolKeyed(property),
    );
    if (properties.some((property) => isOptionalSymbol(property))) return undefined;
    const fields = await Promise.all(
      properties.map(async (property) => await this.#field(property)),
    );
    return resolvedAll(fields);
  }

  /**
   * Whether the properties of a component's fields type are all the fields the component can have.
   * An index signature admits others, except one valued `never`, which is how a tag's fields type
   * says it has none.
   *
   * @param type - A component's fields type.
   * @returns Whether they are; `false` for `any`, a type parameter, or an intersection with one.
   * @throws When the compiler process has exited.
   */
  async #listsEveryField(type: Type): Promise<boolean> {
    const parts = (await intersectionMembers(type)) ?? [type];
    if (!parts.every((part) => isObjectType(part))) return false;
    return (await indexValueTypes(this.#checker, type)).every((value) => isNever(value));
  }

  /**
   * Reads one field of a component's fields type. A field declared by `ref()` is plain whatever
   * its value type, as the runtime stores every reference in a plain array: without
   * `strictNullChecks`, a `ref<number>()` field's value type `number | undefined` collapses to
   * `number` and would otherwise read as a numeric column.
   *
   * @param property - A property of a component's fields type.
   * @returns The field with its column kind, or undefined when its type pins none.
   * @throws When a consulted declaration's source file is no longer available, or the compiler
   *   process has exited.
   */
  async #field(property: CheckerSymbol): Promise<Field | undefined> {
    const [, type, isRef] = await Promise.all([
      consultDeclarations(property, this.files),
      typeOfSymbol(this.#checker, property),
      this.#isRefField(property),
    ]);
    const kind = isRef ? "plain" : await fieldKind(this.#checker, type);
    return kind === undefined ? undefined : { name: symbolName(property), kind };
  }

  /**
   * Whether a field is declared by `ref()`. The fields type maps each default to its value type, so
   * the marker survives only on the declaration the mapped property keeps. Declaration emit drops
   * the marker and writes the field's value type joined with `undefined`, which no other field
   * default produces, so a declared type naming `undefined` in a union marks a ref as well.
   *
   * @param property - A property of a component's fields type.
   * @returns Whether its declared type is a union naming `undefined`, or its declaration's type
   *   carries `__ecstatic_ref_marker`.
   * @throws When a declaration's source file is no longer available, or the compiler process has
   *   exited.
   */
  async #isRefField(property: CheckerSymbol): Promise<boolean> {
    const [declaration] = await declarationsOf(property);
    if (declaration === undefined) return false;
    if (isPropertySignatureDeclaration(declaration) && joinsUndefined(declaration.type)) {
      return true;
    }
    const declared = await typeAtLocation(this.#checker, declaration);
    const marker = await propertyOfType(this.#checker, declared, "__ecstatic_ref_marker");
    return marker !== undefined;
  }

  /**
   * The type of a property, whose declarations are consulted.
   *
   * @param type - Type holding the property.
   * @param name - Property name.
   * @returns The property's type, or undefined when `type` has no such property.
   * @throws When a declaration's source file is no longer available, or the compiler process has
   *   exited.
   */
  async #property(type: Type, name: string): Promise<Type | undefined> {
    return await consultedProperty(this.#checker, type, name, this.files);
  }
}
