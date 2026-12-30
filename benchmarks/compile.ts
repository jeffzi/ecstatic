/**
 * The plain and optimized compiles of the benchmark sources: each writes them as JavaScript under
 * its own directory in `.bench/`, which repset then runs, so no timed process loads TypeScript.
 */

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import type { CallExpression, Node, SourceFile } from "typescript/ast";
import { isArrayLiteralExpression, isCallExpression } from "typescript/ast/is";

import { errorMessage } from "../scripts/caught.js";
import {
  bailDiagnostics,
  type FileBail,
  locatedMessage,
  reasonInfo,
} from "../src/plugin/optimizer/diagnostics.js";
import type { Bail } from "../src/plugin/optimizer/plan.js";
import { firstTokenOffset } from "../src/plugin/optimizer/position.js";
import { createRewriter } from "../src/plugin/optimizer/rewrite.js";
import { openSession, type ProjectView, type Session } from "../src/plugin/optimizer/session.js";
import { skipErased } from "../src/plugin/optimizer/syntax.js";
import { parseGeneration } from "./helpers.js";

/** Thrown when a compile fails; the message carries the cause. */
export class CompileError extends Error {}

/** `plain` emits the sources as they are; `optimized` emits the optimizer's rewrite, in strict mode. */
export type CompileMode = "plain" | "optimized";

/** The repository root, whose layout the compiled tree mirrors under its output directory. */
const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));

/**
 * Gitignored directory the compiles write under, one subdirectory per mode. It sits inside the
 * package and outside `node_modules`, so the compiled `import "ecstatic"` still resolves to `dist/`
 * through the package's own `exports`.
 */
const BENCH_DIR = fileURLToPath(new URL("../.bench/", import.meta.url));

const BENCHMARK_PROJECT = fileURLToPath(new URL("tsconfig.json", import.meta.url));

/** The module the world builders read their generation from; the compile serves it the generation. */
const GENERATION_MODULE = fileURLToPath(new URL("generation.ts", import.meta.url));

const DECLARATION_FILE = /\.d\.[cm]?ts$/u;

/** A TypeScript source extension; the capture keeps a module's `c` or `m` marker for the output's. */
const SOURCE_EXTENSION = /\.([cm]?)tsx?$/u;

/** The optimized compile fails on any bail the optimizer would report under strict. */
const STRICT = true;

/**
 * Compile the benchmark sources into `.bench/<mode>/`.
 *
 * @param mode - Which compile to run.
 * @returns The output directory.
 * @throws GenerationError (as a rejection) when `BENCH_GENERATION` is set to anything but an
 * integer from 1 to 1023; nothing is written.
 * @throws CompileError (as a rejection) when the compile fails.
 * @throws Error (as a rejection) when the compiler process cannot start or exits mid-compile.
 */
export async function prepareBench(mode: CompileMode): Promise<string> {
  const outDir = join(BENCH_DIR, mode);
  const session = await openSession(BENCHMARK_PROJECT);
  try {
    await compileBenchmarks(session, mode, outDir);
  } finally {
    await session.close();
  }
  return outDir;
}

/**
 * Compile the project `session` loaded and write the JavaScript under `outDir`, emptied first, so
 * no output of a source the project no longer has stays behind.
 *
 * In `optimized` mode every source in the project's directory is rewritten through the optimizer,
 * in strict mode; the program's other sources, such as the modules the benchmarks import from
 * `scripts/`, are emitted as they are. In `plain` mode every source is emitted as it is. Each
 * output lands at its source's path relative to the repository root, its extension `.js`. Package
 * imports such as `"ecstatic"` and `"repset"` are emitted as written. `benchmarks/generation.ts`
 * is emitted exporting the generation `BENCH_GENERATION` selects, 1 when it is unset, so the
 * compiled suites build their worlds at it without reading the environment.
 *
 * @param session - Session on the project to compile; after an `optimized` compile it serves the
 * rewritten texts.
 * @param mode - Which compile to run.
 * @param outDir - Directory the JavaScript is written under; its contents are deleted first.
 * @returns Once every output is written.
 * @throws GenerationError (as a rejection) when `BENCH_GENERATION` is set to anything but an
 * integer from 1 to 1023; `outDir` is left untouched.
 * @throws CompileError (as a rejection) when the program has a TypeScript error, the optimizer
 * reports a diagnostic or leaves an `each` call at runtime in `optimized` mode (one over an array
 * literal of storages may stay when the optimizer does not report it), a source lies outside the
 * repository, or the output directory cannot be emptied or an output written; the message carries
 * the errors, or the path and the cause.
 * @throws Error (as a rejection) when the session is closed or its compiler process exited.
 */
export async function compileBenchmarks(
  session: Session,
  mode: CompileMode,
  outDir: string,
): Promise<void> {
  const failed = `${mode} compile of ${session.tsconfig} failed`;
  const generation = parseGeneration(process.env["BENCH_GENERATION"]);

  const view = await session.update({
    [GENERATION_MODULE]: `export const GENERATION: number = ${String(generation)};\n`,
  });
  const errors = await view.errors();
  if (errors !== "") {
    throw new CompileError(`${failed}:\n${errors}`);
  }

  const sources = (await view.sourceFileNames()).filter((file) => !DECLARATION_FILE.test(file));
  const emitted = mode === "optimized" ? await optimizedView(session, view, sources, failed) : view;
  emptyDir(outDir);
  for (const file of sources) {
    if (!isInside(REPO_ROOT, file)) {
      throw new CompileError(`${failed}: ${file} lies outside ${REPO_ROOT}`);
    }
    const output = join(outDir, relative(REPO_ROOT, file).replace(SOURCE_EXTENSION, ".$1js"));
    writeOutput(output, await emitted.emit(file));
  }
}

/**
 * Rewrite every source in the project's directory through the optimizer, in strict mode.
 *
 * @param session - Session on the project.
 * @param view - The session's view of the unchanged program.
 * @param sources - The program's sources, declaration files excluded.
 * @param failed - The prefix of a failure's message.
 * @returns The session's view of the rewritten program.
 * @throws CompileError (as a rejection) when the optimizer reports a diagnostic, or leaves an
 * `each` call at runtime whose storages argument is no array literal.
 * @throws Error (as a rejection) when the session is closed or its compiler process exited.
 */
async function optimizedView(
  session: Session,
  view: ProjectView,
  sources: readonly string[],
  failed: string,
): Promise<ProjectView> {
  const projectDir = dirname(session.tsconfig);
  const rewriter = createRewriter(session);
  const rewritten: Record<string, string> = {};
  const bails: (Bail | FileBail)[] = [];
  const silent: Bail[] = [];
  for (const file of sources.filter((source) => isInside(projectDir, source))) {
    const module = await rewriter.rewrite(view, file);
    bails.push(...module.bails);
    silent.push(...(await refusedSilentBails(view, file, module.bails)));
    if (module.fileBail !== undefined) bails.push(module.fileBail);
    if (module.output !== undefined) rewritten[file] = module.output.text;
  }
  const failures = [
    ...bailDiagnostics(bails, STRICT).map(({ file, line, column, message }) =>
      locatedMessage(file, line, column, message),
    ),
    ...silent.map(silentEachMessage),
  ];
  if (failures.length > 0) throw new CompileError(`${failed}:\n${failures.join("\n")}`);
  return session.update(rewritten);
}

/**
 * Delete a directory and everything under it, when it exists.
 *
 * @param dir - Absolute path of the directory.
 * @throws CompileError naming `dir` and the filesystem's error when the deletion fails.
 */
function emptyDir(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch (error) {
    throw new CompileError(`cannot empty ${dir}: ${errorMessage(error)}`, { cause: error });
  }
}

/**
 * Tell whether a path lies below a directory.
 *
 * @param dir - Absolute path of the directory.
 * @param file - Absolute path to place.
 * @returns Whether `file` lies below `dir`, `dir` itself excluded.
 */
function isInside(dir: string, file: string): boolean {
  const path = relative(dir, file);
  return path !== "" && !path.startsWith("..") && !isAbsolute(path);
}

/**
 * Pick the bails that keep an `each` call at runtime for a reason the optimizer never reports. The
 * optimized benchmark would then time the runtime call unnoticed. An `each` over an array literal
 * of storages is left out, as the optimizer has no loop for that form. So are the other ops, as
 * many benchmarks time their runtime calls on purpose.
 *
 * @param view - The view the bails were found in.
 * @param file - Absolute path of the source the bails are in.
 * @param bails - The bails of the source's calls.
 * @returns The bails the compile fails on, in their given order.
 * @throws Error (as a rejection) when the session is closed or its compiler process exited.
 */
async function refusedSilentBails(
  view: ProjectView,
  file: string,
  bails: readonly Bail[],
): Promise<Bail[]> {
  const silent = bails.filter(
    ({ op, reason }) => op === "each" && reasonInfo(reason).category === "silent",
  );
  if (silent.length === 0) return [];
  const source = await view.sourceFile(file);
  return silent.filter(({ pos }) => !iteratesArrayLiteral(source, pos.offset));
}

/**
 * Tell whether an `each` call's storages argument is an array literal, whatever parentheses and
 * type assertions wrap it.
 *
 * @param source - The file the call is in.
 * @param offset - Offset of the call's first token.
 * @returns Whether the argument is an array literal; false when no call starts at `offset`.
 */
function iteratesArrayLiteral(source: SourceFile, offset: number): boolean {
  const storages = callAt(source, source, offset)?.arguments[0];
  return storages !== undefined && isArrayLiteralExpression(skipErased(storages));
}

/**
 * Find the innermost call that starts at an offset. The calls of a chain such as `f()()` all start
 * at one offset, and the innermost is the one whose callee is a plain name.
 *
 * @param source - The file `node` belongs to.
 * @param node - The node to search, itself included.
 * @param offset - Offset of the call's first token.
 * @returns The call, or `undefined` when none under `node` starts at `offset`.
 */
function callAt(source: SourceFile, node: Node, offset: number): CallExpression | undefined {
  if (offset < node.pos || offset >= node.end) return undefined;
  const inner = node.forEachChild((child) => callAt(source, child, offset));
  if (inner !== undefined) return inner;
  return isCallExpression(node) && firstTokenOffset(source, node) === offset ? node : undefined;
}

/**
 * Word the silent bail of an `each` call with its location.
 *
 * @param bail - The bail to word.
 * @returns The message, prefixed with the call's `file:line:column`.
 */
function silentEachMessage({ pos, reason }: Bail): string {
  const message = `the each() call stays a runtime call (${reasonInfo(reason).text})`;
  return locatedMessage(pos.file, pos.line, pos.column, message);
}

/**
 * Write one compiled output, creating its directory first.
 *
 * @param file - Absolute path of the output.
 * @param text - JavaScript to write.
 * @throws CompileError naming `file` and the filesystem's error when either write fails.
 */
function writeOutput(file: string, text: string): void {
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  } catch (error) {
    throw new CompileError(`cannot write ${file}: ${errorMessage(error)}`, { cause: error });
  }
}
