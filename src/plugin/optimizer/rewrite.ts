/**
 * Rewrites one module: analyzes it, plans its sites, and turns every planned `each` and `query`
 * call into a loop, isolating each failure to the site or file it struck. The file is printed as the
 * source text with the loops, and the preamble they share, spliced in.
 *
 * The preamble holds nothing but the namespace import of the internal entry and the uninitialized
 * `var` slots of the call sites that cache a filter's matcher or a query's target. A loop can run
 * while its module is still loading, when a circular import calls it before the module's body has
 * run; an import binding is live by then, and a `var` binding exists as `undefined`, but a
 * top-level `const` is in its temporal dead zone. So each guard carries its own copy of the
 * runtime's `DEBUG` initializer and its shape keys as literals, and a bundler's `NDEBUG` define
 * folds the copy in place.
 */
import { join } from "node:path";

import type { Expression, SourceFile, Statement } from "typescript/ast";
import {
  createIdentifier,
  createImportClause,
  createImportDeclaration,
  createNamespaceImport,
} from "typescript/ast/factory";
import {
  isCallExpression,
  isExpressionStatement,
  isIdentifier,
  isVariableStatement,
} from "typescript/ast/is";

import { analyze, type FileAnalysis } from "./analysis/analyze.js";
import { PackageRoots } from "./analysis/roots.js";
import type { FileBail } from "./diagnostics.js";
import { inCatalogOrder, type Rule } from "./emit/catalog.js";
import { string } from "./emit/expressions.js";
import { siteDeclarations } from "./emit/filter.js";
import { Loop } from "./emit/loop.js";
import { NameGenerator } from "./emit/names.js";
import { printSpliced, type PrintedFile, type Replacement } from "./emit/print.js";
import { type NodeID, type Site, UNRESOLVED_MODULE, type ViewFacts } from "./facts.js";
import { type NodeTable, tableNode } from "./nodes.js";
import { type Bail, type Inlining, plan, thrownMessage } from "./plan.js";
import type { ProjectView, Session } from "./session.js";

/** The entry point generated code reaches the runtime through. */
const INTERNAL_MODULE = "ecstatic/internal";

/** One module after analysis, plan, and emit. */
export interface RewrittenModule {
  /** The rewritten text and its source map; `undefined` when no call was rewritten. */
  readonly output: PrintedFile | undefined;
  /** The calls that keep their runtime form, in plan order, then those whose rewrite failed. */
  readonly bails: readonly Bail[];
  /** Set when analyzing the file threw; the file is then left unchanged and `bails` is empty. */
  readonly fileBail: FileBail | undefined;
  /**
   * The declaration files the shape resolution of the module's sites consulted, those that can make
   * a call that names nothing yet a site, and the `src/ecstatic/debug.ts` its shape guards copy
   * `DEBUG` from when a call was rewritten; sorted and unique. A change to any of them can change the
   * rewrite.
   */
  readonly consulted: readonly string[];
  /**
   * The path of each import the rewrite depends on that names no module yet, as the import writes
   * it, extension included; sorted and unique. An import by a package's or an alias's name has none.
   */
  readonly missing: readonly string[];
  /**
   * Whether a change to a file `consulted` leaves out can change the rewrite: an import it depends
   * on names no module yet, or analyzing the file threw.
   */
  readonly incomplete: boolean;
}

/** Replaceable steps of a rewrite, so a test can make one of them throw. */
export interface RewriteSeams {
  /** Analyzes a file; {@link analyze} when absent. */
  readonly analyze?: typeof analyze;
  /** Emits one planned rewrite into the file; `file.inline` when absent. */
  readonly inline?: (file: EmitFile, inlining: Inlining, views: readonly ViewFacts[]) => void;
}

/** Rewrites the modules of one project, sharing one package root cache across them. */
export interface Rewriter {
  /**
   * Rewrites a project file as `view` serves it.
   *
   * A call whose rewrite throws, or that resolves to another package root than the file's first
   * rewritten call, keeps its runtime call and becomes an `INTERNAL` bail; the file's other calls
   * are still rewritten. When that root's `DEBUG` cannot be copied for any reason but the session
   * ending, every planned rewrite becomes an `INTERNAL` bail and the file is left unchanged. When
   * analyzing the file throws for any reason but the session ending, the file is left unchanged and
   * reported as one file bail.
   *
   * @param view - The project as the session serves it, held until the rewrite settles.
   * @param file - Absolute name of the file to rewrite.
   * @returns The rewritten module, its bails, and the files the rewrite depends on.
   * @throws When the file is not part of the program, a later update already replaced `view` and
   *   nothing was using it, the session is closed or its process exited, even during analysis or
   *   while the `DEBUG` gate loads, or the session cannot print the rewritten file; and when
   *   reading a site's call, op, or position throws, or the plan names a call analysis did not
   *   report: an analysis bug.
   */
  rewrite(view: ProjectView, file: string): Promise<RewrittenModule>;
}

/**
 * Creates a rewriter over the project `session` loaded.
 *
 * @param session - The session that parses the runtime's `DEBUG` gate and prints rewritten files.
 * @param seams - Steps that replace the rewriter's own.
 * @returns The rewriter.
 */
export function createRewriter(session: Session, seams: RewriteSeams = {}): Rewriter {
  const context: RewriteContext = {
    session,
    roots: new PackageRoots(),
    analyze: seams.analyze ?? analyze,
    inline: seams.inline ?? inlineInto,
  };
  return {
    rewrite: async (view, file) =>
      await view.use(async () => await rewriteModule(context, view, file)),
  };
}

/** What every rewrite of one {@link Rewriter} shares. */
interface RewriteContext {
  readonly session: Session;
  readonly roots: PackageRoots;
  readonly analyze: typeof analyze;
  readonly inline: NonNullable<RewriteSeams["inline"]>;
}

/** A file to rewrite, with the view that serves it and names the failure of an ended session. */
interface ServedSource {
  readonly view: ProjectView;
  readonly source: SourceFile;
}

interface Emitted {
  /** The file and the module its shape guards copy `DEBUG` from, when at least one call was inlined. */
  readonly inlined: { readonly file: EmitFile; readonly debug: string } | undefined;
  /** The planned rewrites that keep their runtime call, as `INTERNAL` bails. */
  readonly failed: readonly Bail[];
}

/**
 * Emits `inlining` into `file`, lowering the view uses of `views`.
 *
 * @param file - The file being rewritten.
 * @param inlining - The planned rewrite.
 * @param views - The view facts of the rewrite's callback: one entry per storage an `each`
 *   iterates, and one for a `query`.
 * @throws Whatever {@link EmitFile.inline} throws.
 */
function inlineInto(file: EmitFile, inlining: Inlining, views: readonly ViewFacts[]): void {
  file.inline(inlining, views);
}

/**
 * Rewrites the project file `file`, as {@link Rewriter.rewrite} describes.
 *
 * @param context - What the rewriter's rewrites share.
 * @param view - The project as the session serves it.
 * @param file - Absolute name of the file to rewrite.
 * @returns The rewritten module.
 * @throws When the file is not part of the program, the session ends, even during analysis or
 *   while the `DEBUG` gate loads, or the session cannot serve or print the file; and when reading a
 *   site's call, op, or position throws, or the plan names a call analysis did not report: an
 *   analysis bug.
 */
async function rewriteModule(
  context: RewriteContext,
  view: ProjectView,
  file: string,
): Promise<RewrittenModule> {
  const source = await view.sourceFile(file);
  let analysis: FileAnalysis;
  try {
    analysis = await context.analyze(view.checker, source, context.roots);
  } catch (error) {
    const ended = view.endedError(error);
    if (ended !== undefined) throw ended;
    return {
      output: undefined,
      bails: [],
      fileBail: {
        reason: "INTERNAL",
        pos: { file, offset: 0, line: 1, column: 1 },
        detail: thrownMessage(error),
      },
      consulted: [],
      missing: [],
      incomplete: true,
    };
  }
  const { bails, rewrites } = plan(analysis.sites);
  const { inlined, failed } = await emitRewrites(context, { view, source }, analysis, rewrites);
  const consulted = new Set([...declarationFiles(analysis.sites), ...analysis.unnamed]);
  if (inlined !== undefined) consulted.add(inlined.debug);
  consulted.delete(file);
  const names = [...consulted].toSorted();
  const unresolved = names.filter((name) => name.startsWith(UNRESOLVED_MODULE));
  return {
    output: inlined === undefined ? undefined : await inlined.file.print(),
    bails: [...bails, ...failed],
    fileBail: undefined,
    consulted: names.filter((name) => !name.startsWith(UNRESOLVED_MODULE)),
    missing: unresolved
      .map((name) => name.slice(UNRESOLVED_MODULE.length))
      .filter((path) => path !== ""),
    incomplete: unresolved.length > 0,
  };
}

/**
 * Emits every rewrite of `rewrites` into the served file that it can, copying the `DEBUG` gate of
 * the package root the first rewritten call resolves to.
 *
 * @param context - What the rewriter's rewrites share.
 * @param served - The file to rewrite and the view it came from.
 * @param analysis - The file's sites and the node table their IDs index.
 * @param rewrites - The planned rewrites of the file's sites.
 * @returns The file when a call was inlined, and the rewrites that failed: those of another root,
 *   those whose inlining threw, and every one when the `DEBUG` gate cannot be copied.
 * @throws When the session is closed or its process exited, or a rewrite's call is no site of
 *   `analysis`.
 */
async function emitRewrites(
  context: RewriteContext,
  { view, source }: ServedSource,
  analysis: FileAnalysis,
  rewrites: readonly Inlining[],
): Promise<Emitted> {
  const [first] = rewrites;
  if (first === undefined) return { inlined: undefined, failed: [] };
  const byCall = indexSites(analysis.sites);
  const { root } = siteOf(byCall, first.call);
  let file: EmitFile;
  try {
    file = await createEmitFile(context.session, source, analysis.table, { root });
  } catch (error) {
    const ended = view.endedError(error);
    if (ended !== undefined) throw ended;
    const detail = thrownMessage(error);
    return { inlined: undefined, failed: rewrites.map((rewrite) => internalBail(rewrite, detail)) };
  }
  const failed: Bail[] = [];
  for (const rewrite of rewrites) {
    const site = siteOf(byCall, rewrite.call);
    if (site.root !== root) {
      failed.push(internalBail(rewrite, otherRootDetail(site.root, root)));
      continue;
    }
    try {
      context.inline(file, rewrite, site.callback?.views ?? []);
    } catch (error) {
      failed.push(internalBail(rewrite, thrownMessage(error)));
    }
  }
  const inlined = failed.length === rewrites.length ? undefined : { file, debug: debugPath(root) };
  return { inlined, failed };
}

/**
 * The detail of the bail of a call that resolves to another package root than the file's.
 *
 * @param root - The package root the call resolves to.
 * @param copied - The package root the file's shape guards copy `DEBUG` from.
 * @returns The detail.
 */
function otherRootDetail(root: string, copied: string): string {
  return `the call resolves to the ecstatic package root ${root}, not ${copied}, which the file's shape guards copy DEBUG from`;
}

/**
 * The `INTERNAL` bail of the call a rewrite would have inlined.
 *
 * @param rewrite - The rewrite that failed.
 * @param detail - Why it failed.
 * @returns The bail.
 */
function internalBail({ op, pos, call }: Inlining, detail: string): Bail {
  return { op, pos, call, reason: "INTERNAL", detail };
}

/**
 * Maps the call of every site in `sites`, nested sites included, to its site.
 *
 * @param sites - The sites to index.
 * @param byCall - The map the sites are added to.
 * @returns `byCall`.
 */
function indexSites(sites: readonly Site[], byCall = new Map<NodeID, Site>()): Map<NodeID, Site> {
  for (const site of sites) {
    byCall.set(site.call, site);
    indexSites(site.nested, byCall);
  }
  return byCall;
}

/**
 * The site whose call is `call`.
 *
 * @param byCall - Sites keyed by their call.
 * @param call - The call of a planned rewrite.
 * @returns The site.
 * @throws Error when no site has that call, which a plan of the same sites never yields.
 */
function siteOf(byCall: ReadonlyMap<NodeID, Site>, call: NodeID): Site {
  const site = byCall.get(call);
  if (site === undefined) throw new Error(`no analyzed site has the planned call ${call}`);
  return site;
}

/**
 * The declaration files the shape resolution of `sites` consulted.
 *
 * @param sites - The sites, whose nested sites count too.
 * @returns The files, in site order, with duplicates.
 */
function declarationFiles(sites: readonly Site[]): string[] {
  return sites.flatMap((site) => [...site.declarationFiles, ...declarationFiles(site.nested)]);
}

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
   * (`src/ecstatic/query-sources.ts`) visits for a `query`, lowering the view uses of its callback. A throw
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

/**
 * The runtime's `DEBUG` module of an ecstatic package root.
 *
 * @param root - Directory of the ecstatic package root.
 * @returns Absolute path of the root's `src/ecstatic/debug.ts`.
 */
function debugPath(root: string): string {
  return join(root, "src", "ecstatic", "debug.ts");
}

/**
 * Takes the initializer of the top-level `DEBUG` declaration in `root`'s `src/ecstatic/debug.ts`.
 *
 * @param session - Session that parses the file, which lies outside its program, and keeps the
 *   parse until the file's text changes.
 * @param root - Directory of the ecstatic package root.
 * @returns The initializer.
 * @throws When the file cannot be read, naming it; when it declares no top-level `DEBUG` with an
 *   initializer, naming it; or when the session is closed or its process exited.
 */
export async function loadDebug(
  session: Pick<Session, "parse">,
  root: string,
): Promise<Expression> {
  const path = debugPath(root);
  const file = await session.parse(path);
  for (const statement of file.statements) {
    if (!isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      const { name, initializer } = declaration;
      if (isIdentifier(name) && name.text === "DEBUG" && initializer !== undefined) {
        return initializer;
      }
    }
  }
  throw new Error(`${path}: no top-level DEBUG declaration with an initializer`);
}
