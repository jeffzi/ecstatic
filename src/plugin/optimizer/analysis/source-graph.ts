/**
 * What decides the static types of a program, as a graph of {@link Part}s, each resolved once per
 * checker and shared by every walk that reaches it. Only what one part leads to directly is shared,
 * never what a whole walk gathered: a walk stops at what it already followed, so what it gathers from
 * a part inside a cycle is not all that part depends on.
 */

import { dirname, resolve } from "node:path";

import type { CallExpression, Expression, Node } from "typescript/ast";
import {
  isExpressionStatement,
  isIdentifier,
  isImportEqualsDeclaration,
  isParameterDeclaration,
  isSourceFile,
  isStringLiteral,
  isVariableDeclaration,
} from "typescript/ast/is";

import {
  aliasTarget,
  type Checker,
  type CheckerSymbol,
  declarationsOf,
  intersectionMembers,
  moduleExport,
  nodeFileName,
  resolveAlias,
  SymbolFlags,
  type Type,
  typeAlias,
  typeSymbol,
  unionMembers,
  valueSymbolAt,
} from "../compiler.js";
import { UNRESOLVED_MODULE } from "../facts.js";
import { skipWrappers } from "../syntax.js";
import { isModule, symbolName } from "./checker-fields.js";
import type { PackageRoots } from "./roots.js";
import {
  bindingOwner,
  calledName,
  calledOn,
  calleeBranches,
  contextRead,
  declaredReads,
  flowContainer,
  flowReads,
  guardReads,
  guardSource,
  isExport,
  isFunctionWithReturn,
  isModuleSpecifier,
  isReceiver,
  importedName,
  moduleSpecifier,
  namesakes,
  namesUnder,
  receiverOf,
  starSpecifiers,
  statementFunctions,
} from "./type-sources.js";

/** What one part of the program depends on directly. */
export interface Sources {
  readonly files: readonly string[];
  readonly parts: readonly Part[];
}

const NO_SOURCES: Sources = { files: [], parts: [] };

/** A module specifier that is a path, not a package's or an alias's name. */
const PATH_SPECIFIER = /^(?:\.{0,2}\/|\.{1,2}$)/u;

/**
 * What a module specifier that names no module depends on.
 *
 * @param specifier - The specifier.
 * @returns The entry that stands for it among declaration files.
 */
function unresolved(specifier: Node): Sources {
  const text = isStringLiteral(specifier) ? specifier.text : "";
  const path = PATH_SPECIFIER.test(text) ? resolve(dirname(nodeFileName(specifier)), text) : "";
  return { files: [`${UNRESOLVED_MODULE}${path}`], parts: [] };
}

type FindSources = () => Sources | Promise<Sources>;

interface CalleeSources extends Sources {
  /** Whether it calls into the ecstatic runtime, of which only the callee is read. */
  readonly runtime: boolean;
}

/** A piece of the program that decides a type: a name, a declaration, a call, a module. */
export class Part {
  /** The function whose parameter this part types; a walk in that callback leaves it out. */
  readonly parameterOf: Node | undefined;
  /** What the part depends on; undefined until {@link Part.resolve} settles. */
  sources: Sources | undefined;
  #resolving: Promise<Sources> | undefined;
  readonly #find: FindSources;
  readonly #appMark = {};

  constructor(find: FindSources, parameterOf?: Node) {
    this.#find = find;
    this.parameterOf = parameterOf;
  }

  /** What a walk records once it followed the part, or followed it for the app's files alone. */
  mark(appOnly: boolean): object {
    return appOnly ? this.#appMark : this;
  }

  /** Finds what the part depends on, once however many walks ask. */
  async resolve(): Promise<Sources> {
    this.#resolving ??= Promise.resolve(this.#find());
    this.sources = await this.#resolving;
    return this.sources;
  }
}

/** What a name reads. */
interface Reading {
  /** The symbol at the name, an alias not followed; undefined when it refers to nothing. */
  readonly symbol: CheckerSymbol | undefined;
  /** The symbol behind every alias. */
  readonly resolved: CheckerSymbol | undefined;
  /** The declarations of `resolved`. */
  readonly declarations: readonly Node[];
}

/** What a module is asked to export. */
interface Exported {
  readonly name: string;
  /** The symbol exported under the name; undefined when the module exports none. */
  readonly symbol: CheckerSymbol | undefined;
}

/** The graph of each checker, which belongs to one snapshot, with the package roots it was read by. */
const graphs = new WeakMap<Checker, WeakMap<PackageRoots, SourceGraph>>();

/**
 * The graph every walk with one checker and its package roots shares.
 *
 * @param checker - Checker of the program to read.
 * @param roots - The package roots, which locate the ecstatic runtime.
 * @returns The graph, made on the first request.
 */
export function sourceGraph(checker: Checker, roots: PackageRoots): SourceGraph {
  const byRoots = getOrAdd(graphs, checker, () => new WeakMap<PackageRoots, SourceGraph>());
  return getOrAdd(byRoots, roots, () => new SourceGraph(checker, roots));
}

/** What decides the types of one program, found part by part as walks reach them. */
class SourceGraph {
  readonly #checker: Checker;
  readonly #roots: PackageRoots;
  readonly #readings = new Map<Node, Promise<Reading>>();
  readonly #reads = new Map<Node, Part>();
  readonly #declarations = new Map<Node, Part>();
  readonly #contexts = new Map<Node, Part>();
  readonly #guards = new Map<Node, Part>();
  readonly #calls = new Map<Node, Part>();
  readonly #functions = new Map<Node, Part>();
  readonly #copies = new Map<Node, Part>();
  readonly #statements = new Map<Node, Part>();
  readonly #flows = new Map<string, Part>();
  readonly #aliases = new Map<CheckerSymbol, Part>();
  readonly #exports = new Map<CheckerSymbol, Part>();
  readonly #types = new Map<Type, Part>();

  constructor(checker: Checker, roots: PackageRoots) {
    this.#checker = checker;
    this.#roots = roots;
  }

  /** What `root` reads: itself, and each identifier and module specifier under it. */
  read(root: Node): Part {
    return shared(this.#reads, root, async () => {
      const names = namesUnder(root);
      return joined([
        await this.#nameSources(root),
        partsOnly(names.map((name) => this.read(name))),
      ]);
    });
  }

  /** The declarations of a type and its alias, or of each member of a union or intersection. */
  type(type: Type): Part {
    return shared(this.#types, type, async () => {
      const alias = this.#declaredBy(await declarationsOf(await typeAlias(type)));
      const members = (await unionMembers(type)) ?? (await intersectionMembers(type));
      const own =
        members === undefined
          ? this.#declaredBy(await declarationsOf(await typeSymbol(type)))
          : partsOnly(members.map((member) => this.type(member)));
      return joined([alias, own]);
    });
  }

  /**
   * What one name reads: the files declaring it, the modules re-exporting it, what its declarations
   * read, what control flow does to it, and, for a module read whole, what it exports.
   *
   * @param name - The identifier, module specifier, or root of a tree to resolve.
   * @returns What the name depends on, a declaration in its own file adding no file.
   * @throws When a declaring file is no longer available, or the compiler process has exited.
   */
  async #nameSources(name: Node): Promise<Sources> {
    const [reading, member] = await Promise.all([this.#resolve(name), this.#memberSources(name)]);
    const { symbol, resolved, declarations } = reading;
    if (resolved === undefined && isModuleSpecifier(name)) return unresolved(name);
    const parts = [...this.#aliasParts(symbol), ...this.#flowParts(name, reading)];
    if (isModule(resolved) && !isReceiver(name)) parts.push(this.#exported(resolved));
    return joined([this.#declaredBy(declarations, nodeFileName(name)), member, partsOnly(parts)]);
  }

  /** What `name` reads, asked of the checker once. */
  async #resolve(name: Node): Promise<Reading> {
    return await getOrAdd(this.#readings, name, async () => {
      const symbol = await valueSymbolAt(this.#checker, name);
      const resolved = await resolveAlias(this.#checker, symbol);
      return { symbol, resolved, declarations: await declarationsOf(resolved) };
    });
  }

  /**
   * The files holding declarations, and the parts those declarations lead to. A dependency's are not
   * followed.
   *
   * @param declarations - The declarations of one symbol.
   * @param reader - The file reading it, which a declaration of its own does not add.
   * @param partOf - The part a followed declaration leads to.
   * @returns What the symbol depends on.
   */
  #declaredBy(
    declarations: readonly Node[],
    reader?: string,
    partOf = (declaration: Node): Part => this.#declared(declaration),
  ): Sources {
    return {
      files: declarations.map(nodeFileName).filter((file) => file !== reader),
      parts: declarations
        .filter((declaration) => !this.#isDependency(nodeFileName(declaration)))
        .map((declaration) => partOf(declaration)),
    };
  }

  /** What one declaration reads. */
  #declared(declaration: Node): Part {
    return shared(this.#declarations, declaration, () => {
      const parts = declaredReads(declaration).map((read) => this.read(read));
      const context = contextRead(declaration);
      if (context !== undefined) {
        const { fn, statement } = context;
        parts.push(shared(this.#contexts, fn, () => partsOnly([this.read(statement)]), fn));
      }
      return partsOnly(parts);
    });
  }

  /**
   * What decides the type control flow gives a variable or property in the file of a name: a type
   * guard narrows it, and an assignment types a `let` that has neither annotation nor initializer.
   * Both name it, the object it is an element of, a name destructured from the same value, or a copy
   * of it, so each place of the file naming one of those is read, whether or not it narrows anything
   * today.
   *
   * @param name - The node read; only an identifier has a type control flow decides.
   * @param reading - What `name` reads.
   * @returns The part, or none when control flow gives `name` no type.
   */
  #flowParts(name: Node, { resolved, declarations }: Reading): Part[] {
    if (!isIdentifier(name) || resolved === undefined || declarations.length === 0) return [];
    if ((resolved.flags & (SymbolFlags.Variable | SymbolFlags.Property)) === 0) return [];
    const owners = declarations.map(bindingOwner);
    const parameterOf = owners.find(isParameterDeclaration)?.parent;
    const key = [nodeFileName(name), name.text, ...declarations.map(declarationKey)].join(" ");
    const find = async (): Promise<Sources> => {
      const bound = owners.flatMap((owner) =>
        isVariableDeclaration(owner) || isParameterDeclaration(owner) ? namesUnder(owner.name) : [],
      );
      const siblings = await Promise.all(bound.map(async (other) => this.#resolve(other)));
      const flowing = new Set([
        ...declarations,
        ...siblings.flatMap((sibling) => sibling.declarations),
      ]);
      const places = await Promise.all(
        namesakes(name, [name, ...bound]).map(async (other) => {
          const { declarations: declaring } = await this.#resolve(other);
          return declaring.some((declaration) => flowing.has(declaration))
            ? this.#placeParts(other)
            : [];
        }),
      );
      return partsOnly(places.flat());
    };
    return [shared(this.#flows, key, find, parameterOf)];
  }

  /** What can narrow or assign a variable or property at one place that names it. */
  #placeParts(name: Node): Part[] {
    const { calls, operands, copies, branches } = flowReads(name);
    return [
      ...calls.map((call) => this.#called(call)),
      ...operands.map((operand) => this.read(operand)),
      ...copies.map((copy) => this.#copied(copy)),
      ...(branches ? [this.#endings(flowContainer(name))] : []),
    ];
  }

  /** What control flow does to a variable holding a copy. */
  #copied(name: Node): Part {
    return shared(this.#copies, name, async () =>
      partsOnly(this.#flowParts(name, await this.#resolve(name))),
    );
  }

  /** The functions called as a statement of `container`, any of which can never return. */
  #endings(container: Node): Part {
    return shared(this.#statements, container, () =>
      partsOnly(
        statementFunctions(container).map((callee) =>
          shared(this.#functions, callee, async () => this.#calleeSources(callee)),
        ),
      ),
    );
  }

  /**
   * What decides whether a call narrows a value it names: its callee, and its arguments and type
   * arguments, which can pick an overload or the type narrowed to. Of a call into the ecstatic
   * runtime, only the callee is read. A call made as a statement can be an assertion, which narrows
   * what follows it as a test does, so the functions called as statements in its flow are read too:
   * any of them can never return.
   *
   * @param call - The call.
   * @returns The part.
   */
  #called(call: CallExpression): Part {
    return shared(this.#calls, call, async () => {
      const callee = await this.#calleeSources(call.expression);
      if (callee.runtime) return callee;
      const parts = [...(call.typeArguments ?? []), ...call.arguments].map((read) =>
        this.read(read),
      );
      if (isExpressionStatement(call.parent)) parts.push(this.#endings(flowContainer(call)));
      return joined([callee, partsOnly(parts)]);
    });
  }

  /**
   * What decides whether a function narrows its arguments or never returns: the files declaring it,
   * the modules re-exporting it, the object it is read off, and what the type predicate it returns or
   * infers reads. The rest of its body narrows nothing and is not read.
   *
   * @param callee - The callee, or the value of the variable or property that names it.
   * @returns What the callee depends on, every branch of a conditional one included.
   * @throws When a declaring file is no longer available, or the compiler process has exited.
   */
  async #calleeSources(callee: Expression): Promise<CalleeSources> {
    const inner = skipWrappers(callee);
    const branches = calleeBranches(inner);
    if (branches !== undefined) {
      const found = await Promise.all(branches.map(async (one) => this.#calleeSources(one)));
      return { ...joined(found), runtime: found.every(({ runtime }) => runtime) };
    }
    const name = calledName(inner);
    if (name === undefined) {
      const reads = isFunctionWithReturn(inner) ? guardReads(inner) : [inner];
      return { ...partsOnly(reads.map((read) => this.read(read))), runtime: false };
    }
    const [{ symbol, declarations }, member] = await Promise.all([
      this.#resolve(name),
      this.#memberSources(name),
    ]);
    const through = joined([member, partsOnly(this.#aliasParts(symbol))]);
    const files = declarations.map(nodeFileName);
    if (files.some((file) => this.#roots.runtimeRoot(file) !== undefined)) {
      return { ...through, runtime: true };
    }
    const receiver = calledOn(inner);
    const guarded = this.#declaredBy(declarations, nodeFileName(name), (declaration) =>
      this.#guarding(declaration),
    );
    const received = partsOnly(receiver === undefined ? [] : [this.read(receiver)]);
    return { ...joined([through, received, guarded]), runtime: false };
  }

  /** What makes the calls of a declared function narrow an argument. */
  #guarding(declaration: Node): Part {
    return shared(this.#guards, declaration, async () => {
      const source = guardSource(declaration);
      if (source === undefined) return partsOnly([this.#declared(declaration)]);
      if (source.value !== undefined) return await this.#calleeSources(source.value);
      return partsOnly(source.reads.map((read) => this.read(read)));
    });
  }

  /** The modules an import or export alias passes through; none for a symbol that is no alias. */
  #aliasParts(alias: CheckerSymbol | undefined): Part[] {
    if (alias === undefined || (alias.flags & SymbolFlags.Alias) === 0) return [];
    return [shared(this.#aliases, alias, async () => this.#aliasSources(alias))];
  }

  /**
   * The modules an import or export alias passes through on the way to its declaration.
   *
   * @param alias - The alias's symbol.
   * @returns The modules, with the alias it names in turn.
   * @throws When a declaring file is no longer available, or the compiler process has exited.
   */
  async #aliasSources(alias: CheckerSymbol): Promise<Sources> {
    const [target, declarations] = await Promise.all([
      aliasTarget(this.#checker, alias),
      declarationsOf(alias),
    ]);
    if (declarations.some((declaration) => this.#isDependency(nodeFileName(declaration)))) {
      return NO_SOURCES;
    }
    const steps = await Promise.all(
      declarations.map(async (declaration) => {
        if (isImportEqualsDeclaration(declaration)) {
          return partsOnly([this.read(declaration.moduleReference)]);
        }
        const specifier = moduleSpecifier(declaration);
        if (specifier === undefined) return NO_SOURCES;
        const { resolved } = await this.#resolve(specifier);
        if (resolved === undefined) return unresolved(specifier);
        const name = target === undefined ? importedName(declaration) : symbolName(target);
        return await this.#moduleSources(resolved, { name, symbol: target });
      }),
    );
    return joined([...steps, partsOnly(this.#aliasParts(target))]);
  }

  /**
   * The modules a name read off a module (`ecs.each`, `typeof parts.Enemy`,
   * `import("./parts.js").Enemy`) passes through on the way to its declaration.
   *
   * @param name - The name read.
   * @returns The modules; none for any other node, or a name read off no module.
   * @throws When a declaring file is no longer available, or the compiler process has exited.
   */
  async #memberSources(name: Node): Promise<Sources> {
    if (!isIdentifier(name)) return NO_SOURCES;
    const receiver = receiverOf(name);
    if (receiver === undefined) return NO_SOURCES;
    const { resolved: module } = await this.#resolve(receiver);
    if (!isModule(module)) return NO_SOURCES;
    const member = await moduleExport(this.#checker, module, name.text);
    return joined([
      await this.#moduleSources(module, { name: name.text, symbol: member }),
      partsOnly(this.#aliasParts(member)),
    ]);
  }

  /**
   * The file of a module and those of the modules its `export *` declarations bring a symbol in from.
   * For a symbol the module does not export, every file an edit can add the export to. The files of
   * an ecstatic runtime are left out, and a dependency's are not followed.
   *
   * @param module - The module.
   * @param target - What the module exports, or the module itself.
   * @param entered - The modules already entered for `target`, which a cycle of `export *` stops at.
   * @returns The files.
   * @throws When a declaring file is no longer available, or the compiler process has exited.
   */
  async #moduleSources(
    module: CheckerSymbol,
    target: Exported,
    entered = new Set<CheckerSymbol>(),
  ): Promise<Sources> {
    if (entered.has(module)) return NO_SOURCES;
    entered.add(module);
    const found = (await declarationsOf(module)).map(async (declaration) => {
      const file = nodeFileName(declaration);
      if (this.#roots.runtimeRoot(file) !== undefined) return NO_SOURCES;
      const own: Sources = { files: [file], parts: [] };
      if (this.#isDependency(file)) return own;
      const sources = starSpecifiers(declaration).map(async (specifier) => {
        const { resolved: source } = await this.#resolve(specifier);
        if (source === undefined) return unresolved(specifier);
        // An export the module declares itself takes precedence over one of the same name here.
        const exported = await moduleExport(this.#checker, source, target.name);
        return exported === target.symbol
          ? await this.#moduleSources(source, target, entered)
          : NO_SOURCES;
      });
      return joined([own, ...(await Promise.all(sources))]);
    });
    return joined(await Promise.all(found));
  }

  /**
   * The files of a module and of the modules its `export *` declarations name, and what its own
   * exports read: any of them can decide the type of a module read whole, as `await import(...)`,
   * `typeof import(...)`, and a destructured namespace import do. The files of an ecstatic runtime
   * are left out, and a dependency's are not followed.
   *
   * @param module - The module.
   * @returns The part.
   */
  #exported(module: CheckerSymbol): Part {
    return shared(this.#exports, module, async () => {
      const found = (await declarationsOf(module)).map(async (declaration) => {
        const file = nodeFileName(declaration);
        if (!isSourceFile(declaration) || this.#roots.runtimeRoot(file) !== undefined) {
          return NO_SOURCES;
        }
        if (this.#isDependency(file)) return { files: [file], parts: [] };
        const sources = await Promise.all(
          starSpecifiers(declaration).map(async (specifier) => {
            const { resolved } = await this.#resolve(specifier);
            return resolved === undefined
              ? unresolved(specifier)
              : partsOnly([this.#exported(resolved)]);
          }),
        );
        const statements = declaration.statements.filter(isExport);
        return joined([
          { files: [file], parts: statements.map((statement) => this.read(statement)) },
          ...sources,
        ]);
      });
      return joined(await Promise.all(found));
    });
  }

  /**
   * Whether a file belongs to a dependency of the app: the ecstatic runtime, or any file under
   * `node_modules`, the TypeScript library files among them.
   *
   * @param fileName - The file's name.
   * @returns Whether the file is a dependency's.
   */
  #isDependency(fileName: string): boolean {
    return (
      this.#roots.runtimeRoot(fileName) !== undefined ||
      fileName.split(/[/\\]/u).includes("node_modules")
    );
  }
}

/**
 * The part of `parts` under a key, made on the first request.
 *
 * @param parts - The parts made so far, which a new one joins.
 * @param key - What the part is about.
 * @param find - Finds what a new part depends on.
 * @param parameterOf - The function whose parameter a new part types; undefined when it types none.
 * @returns The one part under `key`.
 */
function shared<K>(parts: Map<K, Part>, key: K, find: FindSources, parameterOf?: Node): Part {
  return getOrAdd(parts, key, () => new Part(find, parameterOf));
}

/** The value under a key, made and stored on the first request. */
function getOrAdd<K, V>(
  map: { get(key: K): V | undefined; set(key: K, value: V): unknown },
  key: K,
  make: () => V,
): V {
  const value = map.get(key) ?? make();
  map.set(key, value);
  return value;
}

function partsOnly(parts: readonly Part[]): Sources {
  return { files: [], parts };
}

function joined(sources: readonly Sources[]): Sources {
  return {
    files: sources.flatMap(({ files }) => files),
    parts: sources.flatMap(({ parts }) => parts),
  };
}

function declarationKey(declaration: Node): string {
  return `${nodeFileName(declaration)}:${declaration.pos}`;
}
