/**
 * Rewrites one module: analyzes it, plans its sites, and turns every planned `each` and `query`
 * call into a loop, isolating each failure to the site or file it struck.
 */
import type { SourceFile } from "typescript/ast";

import { analyze, type FileAnalysis } from "./analysis/analyze.js";
import { PackageRoots } from "./analysis/roots.js";
import type { FileBail } from "./diagnostics.js";
import { debugPath } from "./emit/debug.js";
import { createEmitFile, type EmitFile } from "./emit/emit.js";
import type { PrintedFile } from "./emit/print.js";
import { type NodeID, type Site, UNRESOLVED_MODULE, type ViewUse } from "./facts.js";
import { type Bail, type Inlining, plan, type PlanResult, thrownMessage } from "./plan.js";
import type { ProjectView, Session } from "./session.js";

/** One module after analysis, plan, and emit. */
export interface RewrittenModule {
  /** The rewritten text and its source map; `undefined` when no call was rewritten. */
  readonly output: PrintedFile | undefined;
  /**
   * The calls that keep their runtime form, in plan order, then each planned `each` over an array
   * literal of storages, then those whose rewrite failed.
   */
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
  readonly inline?: (file: EmitFile, inlining: Inlining, uses: readonly ViewUse[]) => void;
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
 * Emits `inlining` into `file`, lowering `uses`.
 *
 * @param file - The file being rewritten.
 * @param inlining - The planned rewrite.
 * @param uses - The view uses of the rewrite's callback.
 * @throws Whatever {@link EmitFile.inline} throws.
 */
function inlineInto(file: EmitFile, inlining: Inlining, uses: readonly ViewUse[]): void {
  file.inline(inlining, uses);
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
  const { bails, rewrites } = withoutStorageLists(plan(analysis.sites));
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

/** Whether `inlining` replaces an `each` over an array literal of storages. */
function iteratesList(inlining: Inlining): boolean {
  return inlining.op === "each" && inlining.arrayLiteral;
}

/**
 * Turns every planned `each` over an array literal of storages into a silent bail: the emitter
 * builds the loop of a single storage only.
 *
 * @param planned - The plan of one file.
 * @returns The plan with those calls kept as runtime calls.
 */
function withoutStorageLists({ bails, rewrites }: PlanResult): PlanResult {
  const kept = rewrites
    .filter(iteratesList)
    .map(({ op, pos, call }): Bail => ({ op, pos, call, reason: "OP_NOT_REWRITTEN" }));
  return {
    bails: [...bails, ...kept],
    rewrites: rewrites.filter((inlining) => !iteratesList(inlining)),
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
      context.inline(file, rewrite, site.callback?.views[0]?.uses ?? []);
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
