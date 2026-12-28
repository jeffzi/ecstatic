/**
 * A project session: one compiler process with one project loaded. Its state follows the disk and the
 * text its caller serves in place of the disk's; text that belongs to one module's compile alone goes
 * into a private snapshot, released with that compile.
 */

import { readFileSync } from "node:fs";

import type { Node, SourceFile } from "typescript/ast";

import {
  type Checker,
  closeCompiler,
  type Compiler,
  configuredProject,
  emitJavaScript,
  loadProject,
  parseRetained,
  parseText,
  printTree,
  type Project,
  programErrors,
  programFileNames,
  projectSourceFile,
  projectText,
  release,
  type RetainedSourceFile,
  type Snapshot,
  startCompiler,
  updateSnapshot,
} from "./compiler.js";

/** How to start and end a session's compiler process. */
export interface SessionOptions {
  /** Compiler executable; the one bundled with `typescript` when absent. */
  readonly executable?: string;
  /**
   * Milliseconds {@link Session.close} lets the process answer the requests in flight and exit
   * before killing it; 5000 when absent.
   */
  readonly closeTimeoutMs?: number;
}

const DEFAULT_CLOSE_TIMEOUT_MS = 5000;

/** Thrown by a request to a session that is closed or whose compiler process exited. */
export class SessionEndedError extends Error {}

/**
 * The project as one update of a session left it, or as {@link Session.withText} gives it to a task.
 *
 * The compiler frees the view's program once a later update has replaced it, or the task it was made
 * for has settled, and no request or {@link ProjectView.use} of the view is running; every request
 * through the view rejects from then on. Work that makes more than one request, or keeps nodes, symbols, or types between requests,
 * runs inside {@link ProjectView.use}, started as soon as the update resolves.
 */
export interface ProjectView {
  /**
   * Runs `task` with the view kept usable until it settles, whatever later updates do. Uses may
   * overlap and nest.
   *
   * @param task - The work that queries the view.
   * @returns What `task` resolves to.
   * @throws When the session is closed, or a later update already replaced the view and nothing
   *   else was using it; otherwise whatever `task` throws.
   */
  use<T>(task: () => Promise<T>): Promise<T>;
  /**
   * The program's type checker. A query through it rejects as the view's other requests do when the
   * session is closed or its compiler process exited.
   */
  readonly checker: Checker;
  /**
   * The program's parse of a project file.
   *
   * @param file - Absolute file name.
   * @returns The source file, holding the served text when the session serves one.
   * @throws When the file is not part of the program, or the session is closed or its process exited.
   */
  sourceFile(file: string): Promise<SourceFile>;
  /**
   * Emits JavaScript for a project file whatever the project's emit settings.
   *
   * @param file - Absolute file name.
   * @returns The JavaScript emitted from the served text when the session serves one.
   * @throws When the file is not part of the program, or the session is closed or its process exited.
   */
  emit(file: string): Promise<string>;
  /**
   * The names of every file the program holds, declaration files included.
   *
   * @returns The absolute file names, in the platform's spelling.
   * @throws When the session is closed or its compiler process exited.
   */
  sourceFileNames(): Promise<readonly string[]>;
  /**
   * The type-check errors of the program: its option, global, syntax, and semantic errors.
   *
   * @returns The errors as the compiler formats them; empty when the program has none.
   * @throws When the session is closed or its compiler process exited.
   */
  errors(): Promise<string>;
  /**
   * The error a failed compiler call should reject with when the session has ended. It covers
   * calls on any object the checker handed out, not only those made through the checker itself.
   *
   * @param error - What the failed call threw.
   * @returns `error` itself when it is already a {@link SessionEndedError}; else, when the session
   *   is closed or its compiler process exited, a {@link SessionEndedError} naming the session,
   *   carrying `error` as its cause when the process exited; else `undefined`.
   */
  endedError(error: unknown): SessionEndedError | undefined;
}

/** One compiler process with one project loaded. */
export interface Session {
  /** Absolute path of the project's tsconfig. */
  readonly tsconfig: string;
  /**
   * Serves `files` in place of the disk's text, on top of every earlier update. Concurrent updates
   * apply in call order.
   *
   * @param files - Text to serve, keyed by absolute file name.
   * @returns The project with this update and every earlier one applied.
   * @throws When the session is closed or its compiler process exited.
   */
  update(files?: Readonly<Record<string, string>>): Promise<ProjectView>;
  /**
   * Runs `task` on the session's state with the text of one file replaced. The replacement is
   * private to the task: no later update, and no other task, builds on it.
   *
   * @param file - Absolute name of the file.
   * @param text - The file's text for the task.
   * @param task - The work, given the project with every reported change and the text applied. The
   *   view is held until the task settles.
   * @returns What `task` resolves to.
   * @throws When the session is closed or its compiler process exited; otherwise whatever `task`
   *   throws.
   */
  withText<T>(file: string, text: string, task: (view: ProjectView) => Promise<T>): Promise<T>;
  /**
   * Reads a file from the disk again when the session holds other text of it than `text`, in case
   * the file changed with no {@link Session.notifyChanged} naming it.
   *
   * @param file - Absolute name of the file.
   * @param text - Text of the file from elsewhere, compared only to skip the read.
   * @returns Whether the read gave the session other text of the file than it held, once every
   *   reported change was applied.
   * @throws When the session is closed or its compiler process exited.
   */
  refresh(file: string, text: string): Promise<boolean>;
  /**
   * Records files changed on disk, re-read before the session next answers from its state. A file
   * the session serves keeps its served text, and one that cannot be read counts as missing.
   *
   * @param files - Absolute names of the files changed on disk.
   */
  notifyChanged(files: readonly string[]): void;
  /**
   * Makes the session read every file from the disk again before it next answers from its state, in
   * case files changed or appeared with no {@link Session.notifyChanged} naming them. A file the
   * session serves keeps its served text.
   */
  reread(): void;
  /**
   * Parses a file outside the project's program. The parse is kept, and answers every later call
   * until the file's text on disk changes.
   *
   * @param file - Absolute file name.
   * @returns The parsed source file.
   * @throws When the file cannot be read, naming it, or the session is closed or its process exited.
   */
  parse(file: string): Promise<SourceFile>;
  /**
   * Parses text outside the project's program, for syntax reads only.
   *
   * @param fileName - The name to parse `text` under, whose extension sets the script kind.
   * @param text - The text to parse.
   * @returns The parsed source file.
   * @throws When the session is closed or its compiler process exited.
   */
  parseText(fileName: string, text: string): Promise<SourceFile>;
  /**
   * Prints a syntax tree, nodes built by the factory and nodes of a parse alike, without comments.
   *
   * @param node - Root of the tree to print.
   * @returns The printed text, its lines ending with `\n`.
   * @throws When the session is closed or its compiler process exited.
   */
  print(node: Node): Promise<string>;
  /**
   * Ends the compiler process, killing it when it has not finished by the session's close deadline.
   * Closing again does nothing.
   *
   * @throws When the client fails to close.
   */
  close(): Promise<void>;
}

/**
 * Starts a compiler process and loads the project `tsconfig` names.
 *
 * @param tsconfig - Absolute path of the project's tsconfig.
 * @param options - How to start the compiler process.
 * @returns The open session.
 * @throws When the compiler process cannot start, or the tsconfig cannot be read or parsed; the error
 *   names the tsconfig and the cause.
 */
export async function openSession(
  tsconfig: string,
  options: SessionOptions = {},
): Promise<Session> {
  const closeTimeoutMs = options.closeTimeoutMs ?? DEFAULT_CLOSE_TIMEOUT_MS;
  try {
    const compiler = await startCompiler(options.executable);
    try {
      return new ProjectSession(
        tsconfig,
        compiler,
        await loadProject(compiler.api, tsconfig),
        closeTimeoutMs,
      );
    } catch (error) {
      // A close failing after the load failed is a symptom; the load error names the cause.
      await closeCompiler(compiler, closeTimeoutMs).catch(() => {});
      throw error;
    }
  } catch (error) {
    throw new Error(`cannot open a session on ${tsconfig}: ${String(error)}`, { cause: error });
  }
}

/**
 * Releases `held` in the compiler process without waiting for the answer.
 *
 * @param held - The snapshot or parse nothing uses any more, or the request for it.
 */
function startRelease(held: Snapshot | Promise<RetainedSourceFile>): void {
  // The release fails only when the process ended, which freed everything it held.
  void Promise.resolve(held)
    .then(release)
    .catch(() => {});
}

/** One snapshot, released once its maker drops it and its last use ends. */
class CountedSnapshot {
  readonly snapshot: Snapshot;
  /** The running uses, plus the maker's own hold until it drops it. */
  #holds = 1;

  constructor(snapshot: Snapshot) {
    this.snapshot = snapshot;
  }

  /**
   * Holds the snapshot while `task` runs.
   *
   * @param task - The work that needs the snapshot.
   * @returns What `task` resolves to.
   * @throws When the snapshot is already released; otherwise whatever `task` throws.
   */
  async use<T>(task: () => Promise<T>): Promise<T> {
    if (this.#holds === 0) {
      throw new Error(
        "a later update replaced this project view, or the task it was made for ended, and no use was holding it",
      );
    }
    this.#holds++;
    try {
      return await task();
    } finally {
      this.drop();
    }
  }

  /** Drops one hold; the last one dropped releases the snapshot. */
  drop(): void {
    this.#holds--;
    if (this.#holds === 0) startRelease(this.snapshot);
  }
}

/** Sends one compiler request that needs a view's snapshot. */
type Ask = <T>(request: () => Promise<T>) => Promise<T>;

/**
 * `checker` with every method call sent through `ask`.
 *
 * @param checker - The checker of one snapshot.
 * @param ask - Sends each call.
 * @returns The guarded checker.
 */
function guarded(checker: Checker, ask: Ask): Checker {
  return new Proxy(checker, {
    get: (target, key) => {
      const member: unknown = Reflect.get(target, key);
      if (typeof member !== "function") return member;
      // Every checker method answers with a promise, so a refusal is one too.
      return async (...args: unknown[]): Promise<unknown> =>
        await ask(async () => {
          const result: unknown = await Reflect.apply(member, target, args);
          return result;
        });
    },
  });
}

/**
 * Reads a file to parse. It blocks, so that `parse` keeps the new parse before it first yields, and
 * concurrent calls for an unchanged file share it.
 *
 * @param file - Absolute file name.
 * @returns The file's text.
 * @throws When the file cannot be read, naming it.
 */
function readSource(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    throw new Error(`cannot parse ${file}: ${String(error)}`, { cause: error });
  }
}

/** The kept parse of a file outside the program. */
interface KeptParse {
  readonly text: string;
  readonly retained: Promise<RetainedSourceFile>;
}

class ProjectSession implements Session {
  readonly tsconfig: string;
  /** The latest update; each update builds on the one before it. */
  #latest: Promise<CountedSnapshot>;
  /** The latest parse of each file {@link Session.parse} read, keyed by the name it was given. */
  readonly #parses = new Map<string, KeptParse>();
  /** The ends of the running {@link ProjectView.use} calls. */
  readonly #uses = new Set<Promise<void>>();
  /** The files reported changed since the last update; `"all"` when any file may have changed. */
  #changed: string[] | "all" = [];
  #closing: Promise<void> | undefined;
  readonly #compiler: Compiler;
  readonly #closeTimeoutMs: number;

  constructor(tsconfig: string, compiler: Compiler, snapshot: Snapshot, closeTimeoutMs: number) {
    this.tsconfig = tsconfig;
    this.#compiler = compiler;
    this.#latest = Promise.resolve(new CountedSnapshot(snapshot));
    this.#closeTimeoutMs = closeTimeoutMs;
  }

  async update(files: Readonly<Record<string, string>> = {}): Promise<ProjectView> {
    return await this.#query(async () => this.#view(await this.#advance(files)));
  }

  async withText<T>(
    file: string,
    text: string,
    task: (view: ProjectView) => Promise<T>,
  ): Promise<T> {
    return await this.#query(async () => {
      const base = await this.#current();
      return await base.use(async () => {
        const held = await projectText(this.#project(base), file);
        const replaced =
          held === text ? base.snapshot : await updateSnapshot(base.snapshot, { [file]: text }, []);
        // The compiler may answer with the snapshot it was given, which is not private.
        if (replaced === base.snapshot) return await task(this.#view(base));
        const own = new CountedSnapshot(replaced);
        try {
          return await task(this.#view(own));
        } finally {
          own.drop();
        }
      });
    });
  }

  async refresh(file: string, text: string): Promise<boolean> {
    return await this.#query(async () => {
      const before = await this.#heldText(file);
      if (before === text) return false;
      this.notifyChanged([file]);
      return (await this.#heldText(file)) !== before;
    });
  }

  notifyChanged(files: readonly string[]): void {
    if (this.#changed !== "all") this.#changed.push(...files);
  }

  reread(): void {
    this.#changed = "all";
  }

  async parse(file: string): Promise<SourceFile> {
    return await this.#query(async () => {
      const text = readSource(file);
      const kept = this.#parses.get(file);
      if (kept?.text === text) return (await kept.retained).sourceFile;
      const retained = parseRetained(this.#compiler.api, file, text);
      this.#parses.set(file, { text, retained });
      if (kept !== undefined) void this.#releaseAfterUses(kept.retained);
      return (await retained).sourceFile;
    });
  }

  async parseText(fileName: string, text: string): Promise<SourceFile> {
    return await this.#query(async () => await parseText(this.#compiler.api, fileName, text));
  }

  async print(node: Node): Promise<string> {
    return await this.#query(async () => await printTree(this.#compiler.api, node));
  }

  async close(): Promise<void> {
    await (this.#closing ??= closeCompiler(this.#compiler, this.#closeTimeoutMs));
  }

  /**
   * Releases a replaced parse once every use running now has ended, since any of them may still
   * print nodes copied from it.
   *
   * @param retained - The replaced parse.
   */
  async #releaseAfterUses(retained: Promise<RetainedSourceFile>): Promise<void> {
    await Promise.all(this.#uses);
    startRelease(retained);
  }

  /**
   * Moves the session's state forward.
   *
   * @param files - Text to serve from here on, keyed by absolute file name.
   * @returns The state with `files`, every reported change and every earlier update applied.
   * @throws When the compiler process exited.
   */
  async #advance(files: Readonly<Record<string, string>>): Promise<CountedSnapshot> {
    const changed = this.#changed;
    this.#changed = [];
    // A failed update stays the latest, so every later update reports the same failure rather
    // than building on a snapshot that missed these changes.
    this.#latest = this.#latest.then(async (base) => {
      const snapshot = await updateSnapshot(base.snapshot, files, changed);
      // The compiler may answer with the snapshot it was given, which is then still the latest.
      if (snapshot === base.snapshot) return base;
      base.drop();
      return new CountedSnapshot(snapshot);
    });
    return await this.#latest;
  }

  /**
   * The session's state with every reported change applied.
   *
   * @returns The latest snapshot, to use before the caller awaits anything else.
   * @throws When the compiler process exited.
   */
  async #current(): Promise<CountedSnapshot> {
    return await (this.#changed !== "all" && this.#changed.length === 0
      ? this.#latest
      : this.#advance({}));
  }

  /**
   * The text the session's state holds for a file, with every reported change applied.
   *
   * @param file - Absolute file name.
   * @returns The text, or undefined when the file is not part of the program.
   * @throws When the compiler process exited.
   */
  async #heldText(file: string): Promise<string | undefined> {
    const current = await this.#current();
    return await current.use(async () => await projectText(this.#project(current), file));
  }

  #project(counted: CountedSnapshot): Project {
    return configuredProject(counted.snapshot, this.tsconfig);
  }

  #view(counted: CountedSnapshot): ProjectView {
    const project = this.#project(counted);
    const ask: Ask = async (request) => await this.#query(async () => await counted.use(request));
    return {
      use: async (task) => {
        this.#assertOpen();
        const { promise: ended, resolve: end } = Promise.withResolvers<void>();
        // The task may replace a parse before its first await, so its use counts before it starts.
        this.#uses.add(ended);
        try {
          return await counted.use(task);
        } finally {
          this.#uses.delete(ended);
          end();
        }
      },
      checker: guarded(project.checker, ask),
      sourceFile: async (file) => await ask(async () => await projectSourceFile(project, file)),
      emit: async (file) => await ask(async () => await emitJavaScript(project, file)),
      sourceFileNames: async () => await ask(async () => await programFileNames(project)),
      errors: async () => await ask(async () => await programErrors(project)),
      endedError: (error) =>
        error instanceof SessionEndedError
          ? error
          : (this.#closedError() ?? this.#exitedError(error)),
    };
  }

  /**
   * Runs `request`, naming this session when it is closed or its compiler process exited.
   *
   * @param request - The compiler request to run.
   * @returns What `request` resolves to.
   * @throws {@link SessionEndedError} when the session is closed or its compiler process exited;
   *   otherwise whatever `request` throws.
   */
  async #query<T>(request: () => Promise<T>): Promise<T> {
    this.#assertOpen();
    return await this.#named(request());
  }

  /** Refuses a request with a {@link SessionEndedError} once this session is closed. */
  #assertOpen(): void {
    const closed = this.#closedError();
    if (closed !== undefined) throw closed;
  }

  /**
   * Awaits `pending`, naming this session when its compiler process exited.
   *
   * @param pending - A request already sent to the compiler process.
   * @returns What `pending` resolves to.
   * @throws {@link SessionEndedError} when the compiler process exited, carrying the request's
   *   error as its cause; otherwise whatever `pending` rejects with.
   */
  async #named<T>(pending: Promise<T>): Promise<T> {
    try {
      return await pending;
    } catch (error) {
      if (error instanceof SessionEndedError) throw error;
      throw this.#exitedError(error) ?? error;
    }
  }

  /**
   * The error a request rejects with once this session is closed.
   *
   * @returns The error naming this session, or `undefined` while the session is open.
   */
  #closedError(): SessionEndedError | undefined {
    if (this.#closing === undefined) return undefined;
    return new SessionEndedError(`the session on ${this.tsconfig} is closed`);
  }

  /**
   * The error a request rejects with once this session's compiler process exited.
   *
   * @param cause - What the request threw.
   * @returns The error naming this session and carrying `cause`, or `undefined` while the process
   *   runs.
   */
  #exitedError(cause: unknown): SessionEndedError | undefined {
    if (!this.#compiler.exited) return undefined;
    return new SessionEndedError(`the compiler process of the session on ${this.tsconfig} exited`, {
      cause,
    });
  }
}
