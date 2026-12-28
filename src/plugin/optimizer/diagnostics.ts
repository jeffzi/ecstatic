/**
 * Turns the bails of a build into the diagnostics it reports. It reads plain values only, so the
 * wording never depends on the compiler.
 */

import { compareCodeUnits, type Position, type Reason } from "./facts.js";
import type { Bail } from "./plan.js";

/**
 * When a reason is reported. `silent` marks a call the optimizer leaves alone by design and is never
 * reported. `strict` marks an eligible call that could not be proven: an error under strict, nothing
 * otherwise. `warning` marks a contract violation reported in every build: an error under strict, a
 * warning otherwise.
 */
export type Category = "silent" | "strict" | "warning";

export interface ReasonInfo {
  readonly id: Reason;
  /** Fills the parenthesis of the diagnostic message. */
  readonly text: string;
  /** Follows the message; absent when the reason has none. */
  readonly hint?: string;
  /** The diagnostic code; absent for a silent reason, which is never reported. */
  readonly code?: number;
  readonly category: Category;
}

/** Where the diagnostic writer substitutes a bail's detail in the text of a reason. */
export const DETAIL_PLACEHOLDER = "<detail>";

// Codes are never reused: a reason that leaves the catalog leaves its code retired.
const REASON_CATALOG: { readonly [R in Reason]: Omit<ReasonInfo, "id"> } = {
  SHAPE_UNRESOLVED: {
    code: 99_910,
    category: "strict",
    text: "the components of the storage or component list, or their fields, are not known statically",
    hint:
      "Type the storage as `Storage<typeof X>` or `Storage<X>`, or write the component list in the " +
      "call, as a literal of module-level components such as `[A, B]`. Declare each component's " +
      "fields by name, none optional, each typed as one kind: `number`, `boolean`, `string`, or a " +
      "`ref()`.",
  },
  STORAGES_DYNAMIC: {
    code: 99_912,
    category: "strict",
    text: "the storages argument is not an array literal of typed storages",
  },
  CALLBACK_NOT_INLINE: {
    code: 99_913,
    category: "strict",
    text: "the callback is not written inline",
    hint: "Write `(e) => { ... }` at the call site.",
  },
  CALLBACK_PARAMS: {
    code: 99_914,
    category: "strict",
    text:
      "the callback has a defaulted, rest, or array-pattern parameter, more than one parameter, " +
      "or a `var` or function redeclaring a name its parameter binds",
    hint: "Use `(e)` or an object pattern, and give each `var` and function a name the parameter does not bind.",
  },
  CALLBACK_ASYNC: {
    code: 99_915,
    category: "warning",
    text: "the callback is async",
    hint: "Views are valid only until the callback returns; collect ids and await between passes.",
  },
  CALLBACK_GENERATOR: {
    code: 99_916,
    category: "strict",
    text: "the callback is a generator function",
  },
  CALLBACK_FUNCTION_BINDINGS: {
    code: 99_917,
    category: "strict",
    text: "the callback uses `this`, `arguments`, `new.target`, or its own name",
    hint: "Use an arrow function.",
  },
  VIEW_ESCAPES: {
    code: 99_918,
    category: "strict",
    text: `the view \`e\` is used as a value (\`${DETAIL_PLACEHOLDER}\`)`,
    hint: "Read fields on `e`, or keep `e.id`.",
  },
  UNSUPPORTED_ASSIGNMENT: {
    code: 99_919,
    category: "strict",
    text: "a field is the target of a destructuring assignment or a `for…of` head",
  },
  INTERNAL: {
    code: 99_920,
    category: "strict",
    text: `internal error (\`${DETAIL_PLACEHOLDER}\`); please report it`,
  },
  NDEBUG_BOUND: {
    code: 99_921,
    category: "warning",
    text: "`NDEBUG` is declared in scope at the call",
    hint: "Rename the declaration; the optimized loop's debug check reads the global `NDEBUG`.",
  },
  CALLBACK_TAGGED_TEMPLATE: {
    code: 99_922,
    category: "strict",
    text: "the callback holds a tagged template, which the optimized loop would duplicate",
    hint: "Move the tagged template into a function declared outside the callback.",
  },
  ARG_COUNT: {
    category: "silent",
    text: "the arguments match no rewritable overload, or one is a spread",
  },
  NOT_STATEMENT: {
    category: "silent",
    text: "the call's value is used",
  },
  OP_NOT_REWRITTEN: {
    category: "silent",
    text: "the call form has no rewrite in this version, or the call holds a compiled loop",
  },
  ELISION_UNSAFE: {
    category: "silent",
    text: "the current entity can have left the loop's row by the time the call runs",
  },
};

/**
 * The catalog row of a reason, built anew on each call.
 *
 * @param reason - Reason to describe.
 * @returns The catalog entry for `reason`, with its `id` set to `reason`.
 */
export function reasonInfo(reason: Reason): ReasonInfo {
  return { id: reason, ...REASON_CATALOG[reason] };
}

/** An `INTERNAL` bail covering a whole file: analyzing the file threw, so it names no call. */
export interface FileBail {
  /** The thrown value's message. */
  readonly detail: string;
  /** The file's start. */
  readonly pos: Position;
  readonly reason: "INTERNAL";
}

/** One reported bail, located at its call, or at the start of its file for a file bail. */
export interface BailDiagnostic {
  readonly file: string;
  readonly category: "error" | "warning";
  readonly message: string;
  /** The reason's diagnostic code. */
  readonly code: number;
  /** 0-based offset of the call in the file text. */
  readonly start: number;
  /** 1-based. */
  readonly line: number;
  /** 1-based, in UTF-16 code units. */
  readonly column: number;
}

/**
 * Turns the bails a build reports into diagnostics.
 *
 * Under strict, every strict and warning bail, `INTERNAL` included, is an error. Without strict,
 * warning bails are warnings, and an `INTERNAL` bail is a warning whose message starts with its
 * position (a file bail's message already names its file), so an internal failure never fails a
 * lenient build. Silent bails are never reported.
 *
 * @param bails - The bails of the build's files, in any order.
 * @param strict - Whether the build runs under strict.
 * @returns One diagnostic per reported bail, ordered by file name, then offset.
 */
export function bailDiagnostics(
  bails: readonly (Bail | FileBail)[],
  strict: boolean,
): readonly BailDiagnostic[] {
  const sorted = bails.toSorted((a, b) => {
    const byFile = compareCodeUnits(a.pos.file, b.pos.file);
    return byFile === 0 ? a.pos.offset - b.pos.offset : byFile;
  });
  const diagnostics: BailDiagnostic[] = [];
  for (const bail of sorted) {
    const { code } = reasonInfo(bail.reason);
    if (code === undefined || !isReported(bail, strict)) continue;
    const { pos } = bail;
    diagnostics.push({
      file: pos.file,
      category: strict ? "error" : "warning",
      code,
      start: pos.offset,
      line: pos.line,
      column: pos.column,
      message: diagnosticMessage(bail, strict),
    });
  }
  return diagnostics;
}

/**
 * Whether a bail produces a diagnostic.
 *
 * @param bail - Bail to report.
 * @param strict - Whether the build runs under strict.
 * @returns `true` always for an `INTERNAL` bail and a warning reason, only under strict for any
 *   other strict reason, and never for a silent one.
 */
function isReported(bail: Bail | FileBail, strict: boolean): boolean {
  if (bail.reason === "INTERNAL") return true;
  const { category } = reasonInfo(bail.reason);
  return category === "warning" || (category === "strict" && strict);
}

/**
 * Words a reported bail's diagnostic. A lenient `INTERNAL` call bail starts with the call's
 * position; a file bail's message already names its file, and its position is only the file's
 * start.
 *
 * @param bail - Reported bail to word.
 * @param strict - Whether the build runs under strict.
 * @returns The diagnostic's message.
 */
function diagnosticMessage(bail: Bail | FileBail, strict: boolean): string {
  const message = bailMessage(bail, strict);
  if (strict || bail.reason !== "INTERNAL" || !("op" in bail)) {
    return message;
  }
  return locatedMessage(bail.pos.file, bail.pos.line, bail.pos.column, message);
}

/**
 * Prefixes a message with the location it is about, as `file:line:column: message`.
 *
 * @param file - The file's name.
 * @param line - The 1-based line.
 * @param column - The 1-based column, in UTF-16 code units.
 * @param message - The message.
 * @returns The located message.
 */
export function locatedMessage(
  file: string,
  line: number,
  column: number,
  message: string,
): string {
  return `${file}:${line}:${column}: ${message}`;
}

/**
 * Words the diagnostic of one bail: what kept the call or file at runtime, why, and the reason's
 * hint when it has one.
 *
 * @param bail - Bail to word.
 * @param strict - Whether the build runs under strict, which the message names.
 * @returns The message, the bail's detail in place of its reason's placeholder.
 */
function bailMessage(bail: Bail | FileBail, strict: boolean): string {
  const { text, hint } = reasonInfo(bail.reason);
  // A replacer function keeps `$&` and its kin in a thrown message verbatim.
  const reason = text.replace(DETAIL_PLACEHOLDER, () => bail.detail ?? "");
  const kept =
    "op" in bail
      ? `ecstatic: The ${bail.op}() call cannot be optimized (${reason}). It compiles to the runtime call`
      : `ecstatic: ${bail.pos.file} could not be analyzed (${reason}). Its calls compile to the runtime calls`;
  const mode = strict ? " (strict mode)" : "";
  return hint === undefined ? `${kept}${mode}.` : `${kept}${mode}. ${hint}`;
}
