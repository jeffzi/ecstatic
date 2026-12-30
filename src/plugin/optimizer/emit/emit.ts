/**
 * The rewrite of one file: the inlined loop that replaces each rewritten `each` or `query` call,
 * and the preamble those loops share, printed as the source text with them spliced in.
 *
 * The preamble holds nothing but the namespace import of the internal entry and the uninitialized
 * `var` slots of the call sites that cache a filter's matcher or a query's target. A loop can run
 * while its module is still loading, when a circular import calls it before the module's body has
 * run; an import binding is live by then, and a `var` binding exists as `undefined`, but a
 * top-level `const` is in its temporal dead zone. So each guard carries its own copy of the
 * runtime's `DEBUG` initializer and its shape keys as literals, and a bundler's `NDEBUG` define
 * folds the copy in place.
 *
 * It builds through the factory from the file's nodes, the node table, and the plan, and never
 * queries the checker.
 */

import type { Expression, SourceFile, Statement } from "typescript/ast";
import {
  createIdentifier,
  createImportClause,
  createImportDeclaration,
  createNamespaceImport,
} from "typescript/ast/factory";
import { isCallExpression, isExpressionStatement } from "typescript/ast/is";

import type { ViewFacts } from "../facts.js";
import { type NodeTable, tableNode } from "../nodes.js";
import type { Inlining } from "../plan.js";
import type { Session } from "../session.js";
import { inCatalogOrder, type Rule } from "./catalog.js";
import { loadDebug } from "./debug.js";
import { string } from "./expressions.js";
import { siteDeclarations } from "./filter.js";
import { Loop } from "./loop.js";
import { NameGenerator } from "./names.js";
import { printSpliced, type PrintedFile, type Replacement } from "./print.js";

/** The entry point generated code reaches the runtime through. */
const INTERNAL_MODULE = "ecstatic/internal";

/** How a file is rewritten. */
export interface EmitFileOptions {
  /** The ecstatic package root whose `DEBUG` initializer every shape guard copies. */
  readonly root: string;
  /**
   * Called with each inlining once its loop is built, before the file records the loop: the last
   * point a throw leaves the file as it was.
   */
  readonly beforeCommit?: (inlining: Inlining) => void;
}

/** One source file whose `each` and `query` calls are being inlined. */
export interface EmitFile {
  /**
   * Replaces the call of `inlining` with the loops of `eachStorage` and `eachStorageMatched`
   * (`src/ecstatic/entity/each.ts`), run over every storage an `each` lists, or `query`
   * (`src/ecstatic/query.ts`) visits for a `query`, lowering the view uses of its callback. A throw
   * leaves the file as it was before the call, so the caller can keep that site's runtime call.
   *
   * @param inlining - The planned inlining.
   * @param views - The view facts of the inlining's callback: one entry per storage an `each`
   *   iterates, in list order, and one for a `query`.
   * @throws Error when a node of the inlining is not in the node table, is not the call or callback
   *   it should be, or uses the view in a way that has no lowering; when the inlining of an `each`
   *   does not have one pass per storage, or has a pass that carries no fold of the call's literal
   *   filter; when `views` lacks the entry of a storage an `each` iterates or the one of a `query`;
   *   and otherwise as {@link Loop.build} does. Also whatever `beforeCommit` throws, leaving the
   *   file as it was.
   */
  inline(inlining: Inlining, views: readonly ViewFacts[]): void;
  /** The rules of the rewrite catalog the loops inlined so far applied, in catalog order. */
  applied(): Rule[];
  /**
   * Prints the file with every inlined loop and the preamble spliced in.
   *
   * @returns The text, which is the source's own when nothing was inlined, and its source map.
   * @throws When the session cannot print.
   */
  print(): Promise<PrintedFile>;
}

/**
 * Starts the rewrite of `source`.
 *
 * @param session - The session that prints the file and parses the runtime's `DEBUG` initializer.
 * @param source - The file to rewrite.
 * @param table - The node table that maps the file's node IDs.
 * @param options - How the file is rewritten, and the runtime root its shape guards copy `DEBUG`
 *   from.
 * @returns The file, ready to inline its calls.
 * @throws When the root's `src/ecstatic/debug.ts` cannot be read or declares no top-level
 *   `DEBUG` with an initializer, naming the file; or when the session is closed or its process
 *   exited.
 */
export async function createEmitFile(
  session: Session,
  source: SourceFile,
  table: NodeTable,
  options: EmitFileOptions,
): Promise<EmitFile> {
  const debug = await loadDebug(session, options.root);
  return new File({ session, source, table, debug, options });
}

interface FileParts {
  readonly session: Session;
  readonly source: SourceFile;
  readonly table: NodeTable;
  readonly debug: Expression;
  readonly options: EmitFileOptions;
}

/** A file being rewritten, which records each loop only once it is fully built. */
class File implements EmitFile {
  readonly #parts: FileParts;
  readonly #replacements: Replacement[] = [];
  readonly #applied = new Set<Rule>();
  #names: NameGenerator;
  /**
   * The name of the namespace import of the internal entry that a file with at least one rewrite
   * declares once, ahead of its own statements. It must stay an import, whose binding is live
   * before the module's body runs.
   */
  #namespace: string | undefined;
  /**
   * The file-level slots of the inlined call sites: one per pass that caches its filter's matcher,
   * and one per query that caches its target.
   */
  readonly #sites: string[] = [];

  constructor(parts: FileParts) {
    this.#parts = parts;
    this.#names = new NameGenerator(parts.source);
  }

  inline(inlining: Inlining, views: readonly ViewFacts[]): void {
    const { table, debug, options } = this.#parts;
    const call = tableNode(table, inlining.call, "call", isCallExpression);
    const names = new NameGenerator(this.#names);
    const namespace = this.#namespace ?? names.unique("ecstatic_internal");
    const applied = new Set<Rule>();
    const guard = { namespace, debug };
    const loop = new Loop({ table, inlining, names, applied, guard });
    const block = loop.build(call, views);
    options.beforeCommit?.(inlining);

    const target = isExpressionStatement(call.parent) ? call.parent : call;
    this.#replacements.push({ target, node: block });
    this.#names = names;
    this.#namespace = namespace;
    this.#sites.push(...loop.sites);
    for (const rule of applied) this.#applied.add(rule);
  }

  applied(): Rule[] {
    return inCatalogOrder(this.#applied);
  }

  async print(): Promise<PrintedFile> {
    const namespace = this.#namespace;
    const preamble = namespace === undefined ? [] : this.#preambleStatements(namespace);
    const { session, source } = this.#parts;
    return await printSpliced(session, source, preamble, this.#replacements);
  }

  /**
   * The preamble's statements.
   *
   * @param namespace - The name the file's loops reach the internal entry through.
   * @returns The namespace import of the internal entry, then the declaration of the call-site
   *   slots, if any loop caches a matcher or a target.
   */
  #preambleStatements(namespace: string): Statement[] {
    const clause = createImportClause(
      undefined,
      undefined,
      createNamespaceImport(createIdentifier(namespace)),
    );
    const statements: Statement[] = [
      createImportDeclaration(undefined, clause, string(INTERNAL_MODULE)),
    ];
    if (this.#sites.length > 0) statements.push(siteDeclarations(this.#sites));
    return statements;
  }
}
