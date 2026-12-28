/**
 * The project one plugin instance rewrites: its session, and the program files a module id can name.
 */
import { sep } from "node:path";

import { fileKey } from "./optimizer/file-names.js";
import { createRewriter, type Rewriter, type RewrittenModule } from "./optimizer/rewrite.js";
import { openSession, type Session } from "./optimizer/session.js";

/** A declaration file name: `.d.ts`, `.d.mts`, `.d.cts`, or `.d.<extension>.ts`. */
const DECLARATION_FILE = /\.d(?:\.[^./\\]+)?\.[cm]?ts$/u;

/** The project a plugin instance rewrites modules of. */
export class ServedProject {
  readonly #session: Session;
  readonly #rewriter: Rewriter;
  /** The separator the session joins its file names with. */
  readonly #separator: string;
  /** The program's non-declaration files, keyed by {@link fileKey}. */
  readonly #rewritable: ReadonlyMap<string, string>;
  /** Every file name the session gave, keyed by {@link fileKey}. */
  readonly #names = new Map<string, string>();
  /** Whether a rewrite since the last {@link rereadIncomplete} depended on a file it cannot name. */
  #incomplete = false;

  /**
   * @param session - The open session; the project owns it from here on.
   * @param programFiles - Every file the program holds, declaration files included.
   * @param separator - The separator the session joins its file names with; `path.sep` when absent.
   */
  constructor(session: Session, programFiles: readonly string[], separator: string = sep) {
    this.#session = session;
    this.#rewriter = createRewriter(session);
    this.#separator = separator;
    for (const name of programFiles) this.#names.set(this.#key(name), name);
    this.#rewritable = new Map(
      programFiles
        .filter((name) => !DECLARATION_FILE.test(name))
        .map((name) => [this.#key(name), name]),
    );
  }

  /**
   * The {@link fileKey} of a file name, in the session's separator.
   *
   * @param name - The file name.
   * @returns The name's key.
   */
  #key(name: string): string {
    return fileKey(name, this.#separator);
  }

  /** How many files of the program the plugin may rewrite. */
  get rewritableCount(): number {
    return this.#rewritable.size;
  }

  /**
   * The program file a module id names.
   *
   * @param id - The module's id, as Vite names it.
   * @returns The file's name as the session gives it, or undefined when the program holds no such
   *   source file or only a declaration file.
   */
  programFile(id: string): string | undefined {
    return this.#rewritable.get(this.#key(id));
  }

  /**
   * Takes in a change on disk that no file event reported, when `code` hints at one.
   *
   * @param file - The program file's name, as {@link programFile} gives it.
   * @param code - The text Vite hands the plugin.
   * @returns Whether the file had changed on disk, so rewrites that read it read its old text.
   * @throws When the session is closed or its compiler process exited.
   */
  async refresh(file: string, code: string): Promise<boolean> {
    return await this.#session.refresh(file, code);
  }

  /**
   * Rewrites `code` as the text of `file`, against every other file's text on disk.
   *
   * @param file - The program file's name, as {@link programFile} gives it.
   * @param code - The text Vite hands the plugin, which no other rewrite sees.
   * @returns The rewritten module.
   * @throws When the session is closed, its compiler process exited, or the rewrite fails.
   */
  async rewrite(file: string, code: string): Promise<RewrittenModule> {
    const rewritten = await this.#session.withText(
      file,
      code,
      async (view) => await this.#rewriter.rewrite(view, file),
    );
    for (const name of rewritten.consulted) this.#names.set(this.#key(name), name);
    if (rewritten.incomplete) this.#incomplete = true;
    return rewritten;
  }

  /**
   * Makes the next rewrite see a file's change on disk.
   *
   * @param id - The changed file, as Vite names it.
   */
  changed(id: string): void {
    this.#session.notifyChanged([this.#names.get(this.#key(id)) ?? id]);
  }

  /**
   * Makes the next rewrite read every file from the disk again when an earlier one depended on a file
   * it could not name, whose creation or change no file event may have reported.
   */
  rereadIncomplete(): void {
    if (this.#incomplete) this.#session.reread();
    this.#incomplete = false;
  }

  /** Ends the session's compiler process; closing again does nothing. */
  async close(): Promise<void> {
    await this.#session.close();
  }
}

/**
 * Opens a session on `tsconfig` and lists the program files the plugin may rewrite.
 *
 * @param tsconfig - Absolute path of the project's tsconfig.
 * @returns The open project.
 * @throws When the session cannot open, naming the tsconfig and the cause, or the program's files
 *   cannot be listed, after closing the session.
 */
export async function openProject(tsconfig: string): Promise<ServedProject> {
  const session = await openSession(tsconfig);
  try {
    const view = await session.update();
    return new ServedProject(session, await view.sourceFileNames());
  } catch (error) {
    // A failed update or listing most often means the compiler process died, so the close fails as
    // a symptom; the original error names the cause.
    await session.close().catch(() => {});
    throw error;
  }
}
