/**
 * The ecstatic Vite plugin: rewrites the `each()` and `query()` calls of every module the project's
 * program holds into inlined loops, before Vite strips the module's types.
 */
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

import type {
  DevEnvironment,
  Environment,
  EnvironmentModuleNode,
  Plugin,
  ResolvedConfig,
  Rolldown,
} from "vite";

import { bailDiagnostics, locatedMessage } from "./optimizer/diagnostics.js";
import { fileKey } from "./optimizer/file-names.js";
import type { RewrittenModule } from "./optimizer/rewrite.js";
import { type EcstaticOptions, OPTION_KEYS } from "./options.js";
import type { ServedProject } from "./served-project.js";

export type { EcstaticOptions } from "./options.js";

const DEFAULT_PROJECT = "tsconfig.json";

/** What the plugin uses of the context Vite calls a hook with. */
type HookContext = Pick<Rolldown.PluginContext, "warn"> & { readonly environment: Environment };

/** What the plugin uses of the context Vite calls `transform` with. */
type TransformContext = HookContext &
  Pick<Rolldown.TransformPluginContext, "addWatchFile" | "error">;

/**
 * Creates the ecstatic Vite plugin.
 *
 * One plugin instance keeps one compiler process from its first build start until the build ends,
 * the watcher of a watch build closes, or the dev server closes.
 *
 * A module is compiled from the text the plugins before this one made of it, but the component and
 * archetype declarations it uses are read from disk, so changes another plugin makes to those are not
 * seen.
 *
 * In a dev server, an edit reloads the page when at least one module compiled from the edited file
 * is stuck in an import cycle where no module accepts the update, even if another importer accepts
 * it. A module counts as an importer of every file it was compiled from.
 *
 * When a module depends on an import that names no file yet:
 *
 * - The dev server compiles the module again, at its next request, after a change to any file, until
 *   a compile finds the file. The plugin does not tell an open page when the file first appears.
 * - A watch build watches the directory the file would be in, or the nearest one above it that
 *   exists. It rebuilds for every edit in there until the watcher restarts, even once the file is
 *   found. It watches no directory for a file imported by a package's or an alias's name, or whose
 *   directory holds the root or overlaps an output directory: the next rebuild picks up that file.
 *
 * @param options - Which project to rewrite and how to report calls that cannot be optimized.
 * @returns The plugin.
 * @throws TypeError when `options` holds a key other than `project` and `strict`, a `project` that
 *   is not a string, or a `strict` that is not a boolean.
 */
export default function ecstatic(options: EcstaticOptions = {}): Plugin {
  checkOptions(options);
  const strict = options.strict ?? false;
  let root = process.cwd();
  let serving = false;
  let outputs: readonly string[] = [];
  const app = new ServedApp(async (context) => {
    return await openServedProject(context, resolve(root, options.project ?? DEFAULT_PROJECT));
  });
  return {
    name: "ecstatic",
    enforce: "pre",
    configResolved(config) {
      root = config.root;
      serving = config.command === "serve";
      outputs = outputDirectories(config);
    },
    async buildStart() {
      await app.start(this);
    },
    async transform(code, id) {
      const handed = { code, id, strict };
      if (serving) return await transformModule(this, app, handed);
      return await transformModule(this, app, handed, { root, outputs });
    },
    async watchChange(id) {
      await app.fileChanged(id);
    },
    hotUpdate({ file, modules }) {
      return app.modules.modulesToUpdate(this.environment, file, modules);
    },
    async closeBundle() {
      // A watch build closes a bundle at each rebuild; its watcher's close ends the project.
      if (serving || !this.meta.watchMode) await app.leave(this.environment);
    },
    async closeWatcher() {
      await app.close();
    },
  };
}

// ---------------------------------------------------------------------------
// Served modules
// ---------------------------------------------------------------------------

/**
 * What the compiles of one open environment read: for each module, by its id, the
 * {@link fileKey} of its own file and of every file it read since it last changed on disk, and
 * {@link ANY_FILE} while a compile since the latest change of any file needs it. Vite can finish a
 * transform of a module's old text last, so one compile's files never replace another's.
 */
type ReadFiles = Map<string, Set<string>>;

/**
 * Stands among the files a compile read for every file, when any file's change can change it: an
 * import it depends on names no file yet, or its analysis threw.
 */
const ANY_FILE = "";

/** The {@link fileKey} of every file whose change can change a compile. */
function filesRead({ consulted, incomplete }: RewrittenModule): string[] {
  const files = consulted.map((name) => fileKey(name));
  return incomplete ? [...files, ANY_FILE] : files;
}

/**
 * Whether Vite tells the clients of a module's update. It follows the importers up to a module that
 * accepts the update, or to one nothing imports, which reloads the page, and tells nothing when
 * every chain leads back into itself. Vite counts a module as an importer of the files its compile
 * read, so two modules that read each other are such a chain.
 *
 * @param node - The updated module.
 * @param followed - The modules already followed.
 * @returns Whether the update ends at such a module.
 */
function updateEnds(
  node: EnvironmentModuleNode,
  followed = new Set<EnvironmentModuleNode>(),
): boolean {
  if (followed.has(node)) return false;
  followed.add(node);
  if (node.isSelfAccepting === true || node.importers.size === 0) return true;
  return [...node.importers].some(
    (importer) => importer.acceptedHmrDeps.has(node) || updateEnds(importer, followed),
  );
}

/** Tells every client of an environment to load its page again. */
const FULL_RELOAD = { type: "full-reload", path: "*" } as const;

/**
 * Tells an environment's clients that a module changed.
 *
 * @param environment - The environment.
 * @param node - The module.
 * @returns Once the message is sent; with HMR off, none is.
 */
async function reload(environment: DevEnvironment, node: EnvironmentModuleNode): Promise<void> {
  if (updateEnds(node)) await environment.reloadModule(node);
  else if (environment.config.server.hmr !== false) environment.hot.send(FULL_RELOAD);
}

/**
 * The files the modules of each open environment were compiled from. Each environment holds its own
 * copy of a module, which plugins ahead of the optimizer may hand it with text of its own.
 */
class ServedModules {
  readonly #open = new Map<Environment, ReadFiles>();
  /** The moment of the latest change; every change counts it up. */
  #now = 0;
  /** When each file last changed on disk, keyed by {@link fileKey}. */
  readonly #changed = new Map<string, number>();

  /** The moment to give {@link isStale} for a compile that starts now. */
  get now(): number {
    return this.#now;
  }

  /**
   * Opens an environment; opening it again does nothing.
   *
   * @param environment - The environment that starts to serve modules.
   */
  open(environment: Environment): void {
    if (!this.#open.has(environment)) this.#open.set(environment, new Map());
  }

  /**
   * Closes an environment and forgets what it served.
   *
   * @param environment - The environment that stops serving modules.
   * @returns Whether it was the last one open; false when it was not open.
   */
  close(environment: Environment): boolean {
    return this.#open.delete(environment) && this.#open.size === 0;
  }

  /** Closes every environment and forgets every change. */
  clear(): void {
    this.#open.clear();
    this.#changed.clear();
  }

  /**
   * Adds what a compile of a module read to what its earlier compiles read.
   *
   * @param environment - The environment of the transform.
   * @param id - The module's id.
   * @param rewritten - The compile.
   */
  record(environment: Environment, id: string, rewritten: RewrittenModule): void {
    const modules = this.#open.get(environment);
    if (modules === undefined) return;
    // Its own file too: when the file changes with no event, Vite leaves the copies of the module in
    // the other environments as they are.
    const read = modules.get(id) ?? new Set([fileKey(id)]);
    for (const key of filesRead(rewritten)) read.add(key);
    modules.set(id, read);
  }

  /**
   * Whether a compile that just ended must run again, as a file it read has changed since it
   * started.
   *
   * @param rewritten - The compile.
   * @param started - The moment the compile started, from {@link now}.
   * @returns Whether to compile the module again.
   */
  isStale(rewritten: RewrittenModule, started: number): boolean {
    return filesRead(rewritten).some((key) => (this.#changed.get(key) ?? 0) > started);
  }

  /**
   * Records that a file changed on disk, and makes every open dev server environment transform the
   * modules that read it, and those that any change can change, again at their next request, even
   * with HMR off.
   *
   * @param file - The changed file, as Vite names it.
   * @returns The modules that read the file, each after its environment; one that any change can
   *   change is left out unless it read this file.
   */
  fileChanged(file: string): readonly [DevEnvironment, EnvironmentModuleNode][] {
    const key = fileKey(file);
    this.#now += 1;
    this.#changed.set(key, this.#now);
    this.#changed.set(ANY_FILE, this.#now);
    const dependents = [...this.#dependents(key)];
    // Vite calls `hotUpdate` only with HMR on. Without it, Vite reuses the compile of a module that
    // imports the changed file and refreshes only its imports, unless the module is already
    // invalidated outright.
    for (const [environment, node] of [...dependents, ...this.#dependents(ANY_FILE)]) {
      environment.moduleGraph.invalidateModule(node);
    }
    for (const modules of this.#open.values()) {
      modules.delete(file);
      // A marked module is invalidated by now, and its next compile marks it again if it still must.
      // A compile never drops the mark itself, as one of older text can end last.
      for (const read of modules.values()) read.delete(ANY_FILE);
    }
    return dependents;
  }

  /**
   * Handles a change on disk that no file event reported, found while an environment transforms the
   * changed file: does what {@link fileChanged} does, then reloads the modules that read the file,
   * since Vite sends no hot update for it.
   *
   * @param environment - The environment of the transform, which holds the file's new text.
   * @param file - The changed file, as Vite names it.
   * @returns Once every reload is pushed to the clients.
   */
  async changeFound(environment: Environment, file: string): Promise<void> {
    // This environment's copy of the module is being transformed from the new text already.
    this.#open.get(environment)?.delete(file);
    const dependents = this.fileChanged(file);
    await Promise.all(dependents.map(async ([owner, node]) => reload(owner, node)));
  }

  /**
   * The modules a hot update of `file` updates: those Vite found, and the ones that read the file
   * which it left out. Vite updates the importers of a changed module only up to one that accepts
   * the update, which can be the changed module itself. When Vite would tell the clients nothing of
   * one of them, they are told to reload here instead.
   *
   * @param environment - The updated environment.
   * @param file - The changed file.
   * @param modules - The modules Vite found for the update.
   * @returns The modules to update, none once the clients were told to reload, or undefined when
   *   Vite left none out.
   */
  modulesToUpdate(
    environment: DevEnvironment,
    file: string,
    modules: readonly EnvironmentModuleNode[],
  ): EnvironmentModuleNode[] | undefined {
    const missing: EnvironmentModuleNode[] = [];
    for (const [owner, node] of this.#dependents(fileKey(file))) {
      if (owner === environment && !modules.includes(node)) missing.push(node);
    }
    const updated = [...modules, ...missing];
    if (!updated.every((node) => updateEnds(node))) {
      environment.hot.send(FULL_RELOAD);
      return [];
    }
    return missing.length === 0 ? undefined : updated;
  }

  /**
   * The modules of every open dev server environment that read a file.
   *
   * @param key - The file's {@link fileKey}.
   * @yields Each module its environment's graph holds, after that environment.
   */
  *#dependents(key: string): Generator<[DevEnvironment, EnvironmentModuleNode]> {
    for (const [environment, modules] of this.#open) {
      if (environment.mode !== "dev") continue;
      for (const [id, read] of modules) {
        const node = read.has(key) ? environment.moduleGraph.getModuleById(id) : undefined;
        if (node !== undefined) yield [environment, node];
      }
    }
  }
}

/** The project one plugin instance keeps open while an environment serves modules from it. */
class ServedApp {
  readonly modules = new ServedModules();
  readonly #openProject: (context: HookContext) => Promise<ServedProject>;
  #project: Promise<ServedProject> | undefined;
  /** Environments that closed. One can still transform a module it was loading as it closed. */
  readonly #left = new WeakSet<Environment>();

  /**
   * @param openProject - Opens the project, with the context of the hook that needs it first.
   */
  constructor(openProject: (context: HookContext) => Promise<ServedProject>) {
    this.#openProject = openProject;
  }

  /**
   * Joins the environment of a build that starts, even one that closed before. A watch build starts
   * each rebuild here, and keeps the project it opened.
   *
   * @param context - The context of the build's start.
   * @throws When the project cannot open.
   */
  async start(context: HookContext): Promise<void> {
    this.#left.delete(context.environment);
    const project = await this.join(context);
    project?.rereadIncomplete();
  }

  /**
   * Keeps the project open for an environment, opening it for the first one. A dev server starts
   * only its client environment, so the others join at their first transform.
   *
   * @param context - The context of a hook running in the environment.
   * @returns The project, or undefined once the environment closed.
   * @throws When the project cannot open.
   */
  async join(context: HookContext): Promise<ServedProject | undefined> {
    const { environment } = context;
    if (this.#left.has(environment)) return undefined;
    this.modules.open(environment);
    const opening = (this.#project ??= this.#openProject(context));
    try {
      return await opening;
    } catch (error) {
      this.modules.close(environment);
      if (this.#project === opening) this.#project = undefined;
      throw error;
    }
  }

  /**
   * Closes the project once the last environment that joined leaves. A restarting dev server starts
   * its new environments before it closes the old ones, and closes even those that never joined.
   *
   * @param environment - The environment that closed.
   * @throws When the project's compiler process cannot be closed.
   */
  async leave(environment: Environment): Promise<void> {
    this.#left.add(environment);
    if (this.modules.close(environment)) await this.close();
  }

  /** Closes the project, whichever environments still use it. */
  async close(): Promise<void> {
    const closing = this.#project;
    this.#project = undefined;
    this.modules.clear();
    const project = await closing;
    await project?.close();
  }

  /**
   * Makes later rewrites read a file's change on disk, and the modules that read the file stale.
   *
   * @param id - The changed file, as Vite names it.
   * @throws When the project cannot open.
   */
  async fileChanged(id: string): Promise<void> {
    const project = await this.#project;
    project?.changed(id);
    // Last, so a rewrite that started before the project took in the change counts as older than it.
    this.modules.fileChanged(id);
  }
}

// ---------------------------------------------------------------------------
// Module transform
// ---------------------------------------------------------------------------

/** A module Vite hands the plugin. */
interface HandedModule {
  readonly code: string;
  readonly id: string;
  readonly strict: boolean;
}

/**
 * Rewrites a module of the project's program. When its file turns out to have changed on disk with no
 * file event, the modules compiled from the file's old text are reloaded first.
 *
 * @param context - The transform's plugin context.
 * @param app - The project, and what each environment served from it.
 * @param module - The module.
 * @param build - The directories of the build; absent in a dev server, whose watcher reports every
 *   file under its root.
 * @returns The rewritten text with its source map, or undefined when the module is left unchanged.
 * @throws When the project cannot open, its session ended, or the rewrite fails; and under strict,
 *   the error listing the module's bails.
 */
async function transformModule(
  context: TransformContext,
  app: ServedApp,
  { code, id, strict }: HandedModule,
  build?: BuildDirectories,
): Promise<Rolldown.TransformResult> {
  if (id.includes("?")) return undefined;
  const project = await app.join(context);
  const file = project?.programFile(id);
  if (project === undefined || file === undefined) return undefined;
  const { modules } = app;
  // Before the rewrite notes when it starts, or it would count as older than the change.
  if (await project.refresh(file, code)) await modules.changeFound(context.environment, id);
  const rewritten = await rewriteCurrent(project, modules, {
    environment: context.environment,
    id,
    file,
    code,
  });
  for (const consulted of rewritten.consulted) context.addWatchFile(consulted);
  if (build !== undefined) {
    for (const directory of missingDirectories(rewritten, build)) context.addWatchFile(directory);
  }
  reportBails(context, id, rewritten, strict);
  const { output } = rewritten;
  return output === undefined ? undefined : { code: output.text, map: output.map };
}

/** The directories a build must not watch whole: its root, and those it writes to. */
interface BuildDirectories {
  readonly root: string;
  readonly outputs: readonly string[];
}

/**
 * The directories a build writes to, in any environment.
 *
 * @param config - The resolved config.
 * @returns The absolute directories.
 */
function outputDirectories({ root, environments }: ResolvedConfig): string[] {
  return Object.values(environments).flatMap(({ build: { outDir, rolldownOptions } }) =>
    [rolldownOptions.output ?? {}].flat().map((output) => resolve(root, output.dir ?? outDir)),
  );
}

/**
 * The directories to watch for the missing files a rewrite depends on, since a watcher never reports
 * a path that did not exist when it was told to watch it. A directory is watched whole, so one that
 * holds the root or shares files with an output directory is left out: the build would rebuild for
 * every file of the project, or without end for its own output.
 *
 * @param rewritten - The rewrite.
 * @param build - The directories of the build.
 * @returns The nearest directory that exists around each missing file, each once.
 */
function missingDirectories(
  { missing }: RewrittenModule,
  { root, outputs }: BuildDirectories,
): Set<string> {
  const directories = new Set(missing.map((path) => existingDirectory(dirname(path))));
  for (const directory of directories) {
    const writes = outputs.some((output) => holds(directory, output) || holds(output, directory));
    if (writes || holds(directory, root)) directories.delete(directory);
  }
  return directories;
}

/** The nearest directory that exists, from `directory` up. */
function existingDirectory(directory: string): string {
  return existsSync(directory) ? directory : existingDirectory(dirname(directory));
}

/** Whether `directory` is `path` or holds it, whatever links lead to either. */
function holds(directory: string, path: string): boolean {
  const between = relative(realPath(directory), realPath(path));
  return !/^\.\.(?:[/\\]|$)/u.test(between) && !isAbsolute(between);
}

/** The path with every link in the part of it that exists followed. */
function realPath(path: string): string {
  return existsSync(path)
    ? realpathSync.native(path)
    : join(realPath(dirname(path)), basename(path));
}

/** A module to rewrite for one environment. */
interface ProgramModule {
  readonly environment: Environment;
  readonly id: string;
  /** The module's file, as the project names it. */
  readonly file: string;
  readonly code: string;
}

/**
 * Rewrites a module until no file its rewrite read changed while it ran, and records what the last
 * rewrite read.
 *
 * @param project - The project that holds the module.
 * @param modules - When each file last changed, and what each environment's modules read.
 * @param module - The module.
 * @returns The latest rewrite.
 * @throws When the project's session ended, or the rewrite fails.
 */
async function rewriteCurrent(
  project: ServedProject,
  modules: ServedModules,
  { environment, id, file, code }: ProgramModule,
): Promise<RewrittenModule> {
  for (;;) {
    const started = modules.now;
    const rewritten = await project.rewrite(file, code);
    if (modules.isStale(rewritten, started)) continue;
    // With no await since the check: a change between the two would miss the module.
    modules.record(environment, id, rewritten);
    return rewritten;
  }
}

/**
 * Reports the bails of a module's rewrite: as warnings at their calls, or under strict, when any is
 * reported, as one error listing every one.
 *
 * @param context - The transform's plugin context.
 * @param id - The module's id.
 * @param rewritten - The module's rewrite.
 * @param strict - Whether the plugin runs under strict.
 * @throws The error listing the module's bails, under strict.
 */
function reportBails(
  context: Pick<Rolldown.TransformPluginContext, "warn" | "error">,
  id: string,
  rewritten: RewrittenModule,
  strict: boolean,
): void {
  const { bails, fileBail } = rewritten;
  const diagnostics = bailDiagnostics(
    fileBail === undefined ? bails : [...bails, fileBail],
    strict,
  );
  if (strict) {
    if (diagnostics.length === 0) return;
    const listed = diagnostics.map(({ message, line, column }) =>
      locatedMessage(id, line, column, message),
    );
    context.error(listed.join("\n"));
  }
  for (const { message, line, column } of diagnostics) {
    // Vite's locations count lines from 1 and columns from 0.
    context.warn({ message, loc: { file: id, line, column: column - 1 } });
  }
}

// ---------------------------------------------------------------------------
// Options and project loading
// ---------------------------------------------------------------------------

/**
 * Checks the options a JavaScript config may hand {@link ecstatic} unchecked.
 *
 * @param options - The options given to the plugin.
 * @throws TypeError naming the offending key and listing the valid ones.
 */
function checkOptions(options: object): void {
  const valid = `the valid options are ${Object.keys(OPTION_KEYS).join(", ")}`;
  for (const key of Object.keys(options)) {
    if (!Object.hasOwn(OPTION_KEYS, key))
      throw new TypeError(`ecstatic: unknown option "${key}"; ${valid}`);
  }
  if ("project" in options && typeof options.project !== "string") {
    throw new TypeError(`ecstatic: the option "project" must be a string; ${valid}`);
  }
  if ("strict" in options && typeof options.strict !== "boolean") {
    throw new TypeError(`ecstatic: the option "strict" must be a boolean; ${valid}`);
  }
}

/**
 * Opens the project of a tsconfig, warning when its program holds nothing to rewrite.
 *
 * @param context - The context the warning is reported through.
 * @param tsconfig - Absolute path of the project's tsconfig.
 * @returns The open project.
 * @throws When the optimizer cannot load or the project cannot open.
 */
async function openServedProject(
  context: Pick<HookContext, "warn">,
  tsconfig: string,
): Promise<ServedProject> {
  const openProject = await loadOptimizer();
  const project: ServedProject = await openProject(tsconfig);
  if (project.rewritableCount === 0) {
    context.warn(
      `the program of ${tsconfig} holds no source files, so ecstatic rewrites nothing; set the plugin's project option to the tsconfig that compiles the app`,
    );
  }
  return project;
}

/**
 * Loads the optimizer, which needs the TypeScript 7.1 API. It loads at build start, so a missing or
 * older `typescript` fails the build naming the cause rather than failing the config's import.
 *
 * @returns The function that opens the project.
 * @throws Error naming a missing `typescript`, one without `typescript/async`, or whatever else kept
 *   the optimizer from loading.
 */
async function loadOptimizer(): Promise<typeof import("./served-project.js").openProject> {
  try {
    const { openProject } = await import("./served-project.js");
    return openProject;
  } catch (error) {
    throw new Error(loadFailure(error), { cause: error });
  }
}

/**
 * Words why the optimizer failed to load, from the module loader's error. A loader that wraps the
 * error keeps it as a cause, so the chain is searched for it.
 *
 * @param error - What importing the optimizer threw.
 * @returns The message naming the cause.
 */
function loadFailure(error: unknown): string {
  let cause: unknown = error;
  while (cause instanceof Error) {
    const code = "code" in cause ? cause.code : undefined;
    const detail = `(${cause.message})`;
    if (code === "ERR_MODULE_NOT_FOUND" && cause.message.includes("'typescript'")) {
      return `ecstatic: the optimizer needs the \`typescript\` package, 7.1 or later, which is not installed ${detail}`;
    }
    if (
      code === "ERR_PACKAGE_PATH_NOT_EXPORTED" &&
      /[\\/]typescript[\\/]package\.json/u.test(cause.message)
    ) {
      return `ecstatic: the installed \`typescript\` has no \`typescript/async\` export; the optimizer needs 7.1 or later ${detail}`;
    }
    ({ cause } = cause);
  }
  return `ecstatic: cannot load the optimizer (${String(error)})`;
}
