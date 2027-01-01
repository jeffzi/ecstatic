import { readFileSync, realpathSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { analyze } from "../../src/plugin/optimizer/analysis/analyze.js";
import { sourceFileName } from "../../src/plugin/optimizer/compiler.js";
import {
  type BailDiagnostic,
  bailDiagnostics,
  DETAIL_PLACEHOLDER,
  type FileBail,
  type ReasonInfo,
  reasonInfo,
} from "../../src/plugin/optimizer/diagnostics.js";
import { RULES, type Rule } from "../../src/plugin/optimizer/emit/catalog.js";
import { REASONS, type Site } from "../../src/plugin/optimizer/facts.js";
import {
  type Bail,
  type EachPass,
  plan,
  type PlannedRowCall,
  type PlanResult,
} from "../../src/plugin/optimizer/plan.js";
import {
  createRewriter,
  type RewriteSeams,
  type RewrittenModule,
  type EmitFile,
} from "../../src/plugin/optimizer/rewrite.js";
import { openSession, type Session } from "../../src/plugin/optimizer/session.js";
import { advanceCall } from "../benchmarks/fixtures.js";
import {
  CORPUS_FILES,
  CORPUS_ROOT,
  FIXTURES,
  fixtureOf,
  fixturePath,
  GOLDEN_FILE,
  INPUT_FILE,
  readFixtureFiles,
} from "./fixture-corpus.js";

const BENCHMARK_ROOT = realpathSync(fileURLToPath(new URL("../../benchmarks", import.meta.url)));

const BAIL_CORPUS = "bail";

/** The command that rewrites every golden from the current output. */
const UPDATE_COMMAND = "npx vitest run --project integration -u";

/** Opening the session and rewriting every file of a corpus, on a slow CI runner. */
const CORPUS_TIMEOUT_MS = 180_000;

/** Starts a rewrite claim: a comment saying the fixture's rewrite applies the rule it names. */
const CLAIM_PREFIX = "// rewrite-applies:";

/**
 * A line that mentions a rewrite claim anywhere, near misses included, so a misspelled one, or one
 * that does not stand alone as a line comment, fails.
 */
const CLAIM_MARKER = /rewrite[-_ ]?(?:apply|applies)\b/iu;

/** The grammar of a rewrite claim: the name of one rule of the rewrite catalog. */
const CLAIM_COMMENT = /^\/\/ rewrite-applies: ([a-z-]+)$/u;

/** One rule a fixture's rewrite claim says its rewrite applies, with the file and line of the claim. */
interface Claim {
  readonly file: string;
  readonly line: number;
  readonly rule: Rule;
}

/** A claim of a fixture whose rewrite does not apply the rule the claim names. */
interface ClaimGap {
  readonly fixture: string;
  readonly claim: Claim;
}

const RULE_NAMES: ReadonlySet<string> = new Set(RULES);

/** Whether `name` names a rule of the rewrite catalog. */
function isRule(name: string): name is Rule {
  return RULE_NAMES.has(name);
}

/** Every rule the rewrite claims in `content`, the text of `file` in `fixture`, name, in line order. */
function claimsIn(fixture: string, file: string, content: string): Claim[] {
  return content.split("\n").flatMap((text, i) => {
    const comment = text.trim();
    if (!CLAIM_MARKER.test(comment)) return [];
    const at = `fixture ${fixture}: ${file}:${i + 1}`;
    const name = CLAIM_COMMENT.exec(comment)?.[1];
    if (name === undefined) {
      throw new Error(`${at}: ${JSON.stringify(comment)} does not read "${CLAIM_PREFIX} <rule>"`);
    }
    if (!isRule(name)) {
      throw new Error(`${at}: ${name} names no rule of the rewrite catalog`);
    }
    return [{ file, line: i + 1, rule: name }];
  });
}

/** Every rule the rewrite claims in the `.ts` files of `fixture` name, in file then line order. */
function readClaims(fixture: string): Claim[] {
  return readFixtureFiles(fixture, claimsIn);
}

/**
 * Compares each fixture's rewrite claims with the rules its rewrite applied.
 *
 * @param claimed - The claims each fixture makes, keyed by fixture.
 * @param applied - The rules each fixture's rewrite applied, keyed by fixture.
 * @returns `gaps`, every claim whose fixture's rewrite does not apply its rule, in fixture then
 *   claim order; and `uncovered`, every catalog rule that no claim the rewrite bears out names.
 */
function catalogGaps(
  claimed: ReadonlyMap<string, readonly Claim[]>,
  applied: ReadonlyMap<string, ReadonlySet<Rule>>,
): { gaps: ClaimGap[]; uncovered: Rule[] } {
  const covered = new Set<Rule>();
  const gaps: ClaimGap[] = [];
  for (const fixture of [...claimed.keys()].toSorted()) {
    for (const claim of claimed.get(fixture) ?? []) {
      if (applied.get(fixture)?.has(claim.rule) === true) {
        covered.add(claim.rule);
      } else {
        gaps.push({ fixture, claim });
      }
    }
  }
  return { gaps, uncovered: RULES.filter((rule) => !covered.has(rule)) };
}

/** Starts an expected-diagnostic comment, which marks the line below it. */
const EXPECT_PREFIX = "// expect-diagnostic:";

/**
 * A line that mentions an expected-diagnostic comment anywhere, near misses included, so a misspelled
 * one, or one that does not stand alone as a line comment, fails.
 */
const EXPECT_MARKER = /expect[-_ ]?diagnostics?\b/iu;

/**
 * The grammar of an expected-diagnostic comment: "warning" for a reason reported in every build, the
 * code, the ID, the 1-based column of the call on the line below, and, in backticks, the detail the
 * reason's text substitutes when it has one.
 */
const EXPECT_COMMENT =
  /^\/\/ expect-diagnostic: (warning )?(\d+) ([A-Z_]+) ([1-9]\d*)(?: `(.+)`)?$/u;

const EXPECT_GRAMMAR = `${EXPECT_PREFIX} [warning ]<code> <ID> <column>[ \`<detail>\`]`;

/** One diagnostic a fixture's expect-diagnostic comment calls for. */
interface Expected {
  readonly file: string;
  readonly id: string;
  readonly line: number;
  readonly column: number;
  readonly code: number;
  readonly detail: string | undefined;
  readonly warning: boolean;
}

/** One diagnostic as the harness compares it: where, which reason with which detail, and in which category. */
interface Found {
  readonly file: string;
  readonly id: string;
  readonly category: BailDiagnostic["category"];
  readonly line: number;
  readonly column: number;
  readonly code: number;
  readonly detail: string | undefined;
}

/** What rewriting every file of a corpus gave, with the sites, plan, and applied rules of each file. */
interface CorpusRun {
  readonly modules: ReadonlyMap<string, RewrittenModule>;
  readonly analyzed: ReadonlyMap<string, readonly Site[]>;
  readonly planned: ReadonlyMap<string, PlanResult>;
  readonly applied: ReadonlyMap<string, ReadonlySet<Rule>>;
}

/** The catalog's reason for each reported code. */
const REASONS_BY_CODE: ReadonlyMap<number, ReasonInfo> = new Map(
  REASONS.map(reasonInfo).flatMap((info) =>
    info.code === undefined ? [] : [[info.code, info] as const],
  ),
);

/** Whether the text of `info` substitutes a bail's detail. */
function hasDetail(info: ReasonInfo): boolean {
  return info.text.includes(DETAIL_PLACEHOLDER);
}

/**
 * The detail `message` carries for the reason `info`, read from where the reason's text places it.
 *
 * @param info - The reason the message reports.
 * @param message - The diagnostic's message.
 * @returns The text standing in the placeholder, or `undefined` when the reason substitutes no
 *   detail or the message does not hold the reason's text around it.
 */
function detailOf(info: ReasonInfo | undefined, message: string): string | undefined {
  if (info === undefined || !hasDetail(info)) return undefined;
  const [before = "", after = ""] = info.text.split(DETAIL_PLACEHOLDER);
  const start = message.indexOf(before);
  const end = message.lastIndexOf(after);
  if (start === -1 || end < start + before.length) return undefined;
  return message.slice(start + before.length, end);
}

/** The diagnostic `comment`, on 1-based `line` of `file` in `fixture`, calls for; throws naming the line when malformed. */
function parseExpectation(fixture: string, file: string, comment: string, line: number): Expected {
  const at = `fixture ${fixture}: ${file}:${line}`;
  const match = EXPECT_COMMENT.exec(comment);
  if (match === null) {
    throw new Error(
      `${at}: ${JSON.stringify(comment)} does not read ${JSON.stringify(EXPECT_GRAMMAR)}`,
    );
  }
  const [, mark, codeText = "", id = "", columnText = "", detail] = match;
  const code = Number(codeText);
  const info = REASONS_BY_CODE.get(code);
  if (info?.id !== id) {
    throw new Error(`${at}: ${code} ${id} names no reported reason of the catalog`);
  }
  const warning = mark !== undefined;
  const isWarning = info.category === "warning";
  if (warning !== isWarning) {
    throw new Error(`${at}: ${id} is marked warning = ${warning}, want ${isWarning}`);
  }
  const takesDetail = hasDetail(info);
  if ((detail !== undefined) !== takesDetail) {
    const want = takesDetail ? "needs" : "takes no";
    throw new Error(`${at}: ${id} ${want} a detail`);
  }
  return { file, id, line: line + 1, column: Number(columnText), code, detail, warning };
}

/** Every diagnostic the comments of `content`, the text of `file` in `fixture`, call for, in line order. */
function fileExpectations(fixture: string, file: string, content: string): Expected[] {
  return content.split("\n").flatMap((text, i) => {
    const comment = text.trim();
    return EXPECT_MARKER.test(comment) ? [parseExpectation(fixture, file, comment, i + 1)] : [];
  });
}

/** Every diagnostic the `.ts` files of `fixture` call for, in file then line order. */
function readExpectations(fixture: string): Expected[] {
  return readFixtureFiles(fixture, fileExpectations);
}

/** The message of a fixture whose output differs from its golden, naming the command that rewrites it. */
function goldenMismatch(fixture: string): string {
  return `fixture ${fixture}: output differs from ${GOLDEN_FILE}; run ${UPDATE_COMMAND} to rewrite it`;
}

/** The rules the rewrites of the files of `fixture` applied in `run`. */
function appliedIn(run: CorpusRun, fixture: string): Set<Rule> {
  const rules = new Set<Rule>();
  for (const [file, applied] of run.applied) {
    if (fixtureOf(file) !== fixture) continue;
    for (const rule of applied) rules.add(rule);
  }
  return rules;
}

/** `list` sorted by file, line, column, code, then category. */
function sortedFound(list: readonly Found[]): Found[] {
  return list.toSorted((a, b) => {
    const byFile = a.file.localeCompare(b.file);
    if (byFile !== 0) return byFile;
    if (a.line !== b.line) return a.line - b.line;
    if (a.column !== b.column) return a.column - b.column;
    if (a.code !== b.code) return a.code - b.code;
    return a.category.localeCompare(b.category);
  });
}

/** The diagnostics `all` call for: every one as an error under strict, only the warning ones otherwise. */
function wanted(all: readonly Expected[], strict: boolean): Found[] {
  return sortedFound(
    all
      .filter((e) => strict || e.warning)
      .map(({ file, id, line, column, code, detail }) => ({
        file,
        id,
        category: strict ? "error" : "warning",
        line,
        column,
        code,
        detail,
      })),
  );
}

/** A diagnostic as the harness compares it, with its file named by base name. */
function foundOf({ file, category, line, column, code, message }: BailDiagnostic): Found {
  const info = REASONS_BY_CODE.get(code);
  return {
    file: basename(file),
    id: info?.id ?? "",
    category,
    line,
    column,
    code,
    detail: detailOf(info, message),
  };
}

/** `diagnostics` grouped by the fixture directory of their file, each group sorted. */
function diagnosticsByFixture(diagnostics: readonly BailDiagnostic[]): Map<string, Found[]> {
  const byFixture = Map.groupBy(diagnostics, ({ file }) => fixtureOf(file));
  return new Map(
    [...byFixture].map(([fixture, group]) => [fixture, sortedFound(group.map(foundOf))]),
  );
}

/** Rewrites every one of `files` in one view of `session`, recording each file's sites, plan, and applied rules. */
async function rewriteAll(session: Session, files: readonly string[]): Promise<CorpusRun> {
  const view = await session.update();
  const analyzed = new Map<string, readonly Site[]>();
  const planned = new Map<string, PlanResult>();
  const emitted = new Map<string, EmitFile>();
  const seams: RewriteSeams = {
    analyze: async (checker, source, roots) => {
      const analysis = await analyze(checker, source, roots);
      const file = sourceFileName(source);
      analyzed.set(file, analysis.sites);
      planned.set(file, plan(analysis.sites));
      return analysis;
    },
    inline: (file, inlining, views) => {
      file.inline(inlining, views);
      emitted.set(inlining.pos.file, file);
    },
  };
  const rewriter = createRewriter(session, seams);
  const modules = new Map<string, RewrittenModule>();
  for (const file of files) {
    modules.set(file, await rewriter.rewrite(view, file));
  }
  const applied = new Map(
    [...emitted].map(([file, emit]) => [file, new Set(emit.applied())] as const),
  );
  return { modules, analyzed, planned, applied };
}

/** The module `run` rewrote from `file`; throws when the run did not rewrite it. */
function moduleOf(run: CorpusRun, file: string): RewrittenModule {
  const module = run.modules.get(file);
  if (module === undefined) throw new Error(`${file} was not rewritten`);
  return module;
}

/** The sorted lines of the rewrites of `file` that `keep` accepts; `undefined` when `run` has no plan for it. */
function plannedLines(
  run: CorpusRun,
  file: string,
  keep: (inlining: PlanResult["rewrites"][number]) => boolean,
): number[] | undefined {
  return run.planned
    .get(file)
    ?.rewrites.filter(keep)
    .map(({ pos }) => pos.line)
    .toSorted((a, b) => a - b);
}

/** Every diagnostic of `run`'s bails and file bails, as a build in `strict` mode reports them. */
function runDiagnostics(run: CorpusRun, strict: boolean): readonly BailDiagnostic[] {
  const bails: (Bail | FileBail)[] = [];
  for (const module of run.modules.values()) {
    bails.push(...module.bails);
    if (module.fileBail !== undefined) bails.push(module.fileBail);
  }
  return bailDiagnostics(bails, strict);
}

/** The argument form that tells an in-loop call apart from the other calls of its op. */
function argumentForm({ call }: PlannedRowCall): string {
  if (call.op === "enable") return call.values === undefined ? "bare" : "values";
  return "argument" in call ? call.argument : "plain";
}

/** Whether `call` names a field of a component that the shape of a pass holds as optional. */
function namesOptional({ shape }: EachPass, { call }: PlannedRowCall): boolean {
  if (!("field" in call)) return false;
  const { name } = call.field.component;
  return shape.optional.some((component) => component.name === name);
}

/** The passes of the each calls `planned` turns into loops, the only ones whose in-loop calls are rewritten. */
function eachPasses(planned: PlanResult | undefined): EachPass[] {
  return (planned?.rewrites ?? []).flatMap((inlining) =>
    inlining.op === "each" ? inlining.passes : [],
  );
}

/**
 * Each in-loop call `planned` rewrites, as what selects its rewrite.
 *
 * @param planned - The plan of one file; `undefined` gives no key.
 * @returns One key per call: the form, op, and argument form, then `optional` when the field it
 *   reads or writes belongs to an optional component.
 */
function rowCallKeys(planned: PlanResult | undefined): string[] {
  return eachPasses(planned).flatMap((pass) =>
    (pass.rowCalls ?? []).map((row) => {
      const optional = namesOptional(pass, row) ? " optional" : "";
      return `${row.call.form} ${row.call.op} ${argumentForm(row)}${optional}`;
    }),
  );
}

/** Every key of {@link rowCallKeys}: each op variant in both forms, but `get` in world form only. */
const ROW_CALL_KEYS = [
  ...["storage", "world"].flatMap((form) =>
    [
      "has component",
      "has array",
      "hasAny array",
      "enable bare",
      "enable values",
      "disable plain",
      "set field",
      "set field optional",
      "set record",
    ].map((variant) => `${form} ${variant}`),
  ),
  "world get plain",
  "world get plain optional",
];

/** The 1-based line of `index` in `text`. */
function lineOf(text: string, index: number): number {
  return text.slice(0, index).split("\n").length;
}

/** The 1-based line on which the each call of the iteration/helper_call benchmark starts in `text`. */
function helperCallLine(text: string): number {
  const call = advanceCall(text);
  const each = text.lastIndexOf("each(", call);
  if (each < 0) {
    throw new Error(
      `iteration.bench.ts has no each call ahead of its helper call at line ${lineOf(text, call)}`,
    );
  }
  return lineOf(text, each);
}

/** The 1-based line on which the query call of the query/helper_call benchmark starts in `text`. */
function queryHelperCallLine(text: string): number {
  const name = text.indexOf('"query/helper_call"');
  const query = name < 0 ? -1 : text.indexOf(" query(", name);
  if (query < 0) {
    throw new Error("query.bench.ts has no query call in a benchmark named query/helper_call");
  }
  return lineOf(text, query);
}

/**
 * The 1-based line of every query call written in `text` over `[Position]`, the one target of the
 * query suite that is a literal over module-level components, read without the analysis under test.
 */
function hoistableQueryLines(text: string): number[] {
  const calls = text.matchAll(/(?<![\w.])query\([\w.]+, \[Position\],/gu);
  return [...calls].map(({ index }) => lineOf(text, index));
}

/**
 * Finds the each calls written over an array literal, without the analysis under test.
 *
 * @param text - The source to scan.
 * @returns The 1-based line of each such call, in source order.
 */
function storageListLines(text: string): number[] {
  return [...text.matchAll(/(?<![\w.])each\(\[/gu)].map(({ index }) => lineOf(text, index));
}

describe("fixture corpus", () => {
  let session: Session;
  let run: CorpusRun;
  let strictFound: Map<string, Found[]>;
  let lenientFound: Map<string, Found[]>;

  beforeAll(async () => {
    session = await openSession(join(CORPUS_ROOT, "tsconfig.json"));
    run = await rewriteAll(session, CORPUS_FILES);
    strictFound = diagnosticsByFixture(runDiagnostics(run, true));
    lenientFound = diagnosticsByFixture(runDiagnostics(run, false));
  }, CORPUS_TIMEOUT_MS);

  afterAll(() => session.close());

  describe.each(FIXTURES)("fixture %s", (fixture) => {
    const all = readExpectations(fixture);
    const input = fixturePath(fixture, INPUT_FILE);

    it("output equals the golden", async () => {
      const text = moduleOf(run, input).output?.text ?? readFileSync(input, "utf8");

      // oxlint-disable-next-line vitest/valid-expect -- Vitest's `expect(value, message)` form; the rule accepts the message only as a literal
      await expect(text, goldenMismatch(fixture)).toMatchFileSnapshot(
        fixturePath(fixture, GOLDEN_FILE),
      );
    });

    it.each([
      { mode: "strict", strict: true, found: () => strictFound },
      { mode: "lenient", strict: false, found: () => lenientFound },
    ])("$mode diagnostics equal the comments the mode reports", ({ strict, found }) => {
      expect(found().get(fixture) ?? []).toStrictEqual(wanted(all, strict));
    });

    it("output is rewritten exactly when a call plans a rewrite", () => {
      const rewrites = run.planned.get(input)?.rewrites.length ?? 0;

      const rewritten = moduleOf(run, input).output !== undefined;

      expect({ rewritten }).toStrictEqual({ rewritten: rewrites > 0 });
    });

    it.runIf(all.length === 0)("plans a rewrite, as it expects no diagnostic", () => {
      expect(run.planned.get(input)?.rewrites ?? []).not.toHaveLength(0);
    });
  });

  it("applies every rule of the catalog in a fixture that claims it", () => {
    const claimed = new Map(FIXTURES.map((fixture) => [fixture, readClaims(fixture)]));
    const applied = new Map(FIXTURES.map((fixture) => [fixture, appliedIn(run, fixture)]));

    const { gaps, uncovered } = catalogGaps(claimed, applied);

    expect({ gaps, uncovered }).toStrictEqual({ gaps: [], uncovered: [] });
  });
});

describe("reported reasons", () => {
  it("each have a bail fixture whose expect-diagnostic comment names it", () => {
    const named = new Set(
      FIXTURES.filter((fixture) => fixture.startsWith(`${BAIL_CORPUS}/`)).flatMap((fixture) =>
        readExpectations(fixture).map(({ id }) => id),
      ),
    );

    const unnamed = REASONS.map(reasonInfo)
      .filter(({ category }) => category === "strict" || category === "warning")
      .filter(({ id }) => id !== "INTERNAL" && !named.has(id))
      .map(({ id }) => id);

    expect(unnamed).toStrictEqual([]);
  });
});

describe("benchmarks", () => {
  const systemsFile = join(BENCHMARK_ROOT, "systems.ts");
  const iterationFile = join(BENCHMARK_ROOT, "iteration.bench.ts");
  const inLoopFile = join(BENCHMARK_ROOT, "in-loop.bench.ts");
  const queryFile = join(BENCHMARK_ROOT, "query.bench.ts");
  const storageListFile = join(BENCHMARK_ROOT, "storage-list.bench.ts");
  let session: Session;
  let run: CorpusRun;

  beforeAll(async () => {
    session = await openSession(join(BENCHMARK_ROOT, "tsconfig.json"));
    run = await rewriteAll(session, [
      systemsFile,
      iterationFile,
      inLoopFile,
      queryFile,
      storageListFile,
    ]);
  }, CORPUS_TIMEOUT_MS);

  afterAll(() => session.close());

  it("compile every each call of the systems hoisted", () => {
    const systems = run.planned.get(systemsFile);

    expect(moduleOf(run, systemsFile).bails).toStrictEqual([]);
    expect(systems?.rewrites).not.toHaveLength(0);
    expect(
      systems?.rewrites.filter(({ mode }) => mode !== "hoisted").map(({ pos }) => pos.line),
    ).toStrictEqual([]);
  });

  it("compile the helper_call each call realloc-safe", () => {
    const line = helperCallLine(readFileSync(iterationFile, "utf8"));

    const modes = run.planned
      .get(iterationFile)
      ?.rewrites.filter(({ pos }) => pos.line === line)
      .map(({ mode }) => mode);

    expect(modes).toStrictEqual(["realloc-safe"]);
  });

  it.each([
    { suite: "iteration", file: iterationFile },
    { suite: "query", file: queryFile },
  ])("emit every loop planned for the $suite suite", ({ file }) => {
    const reasons = moduleOf(run, file).bails.map(({ reason }) => reason);

    expect(reasons).not.toContain("INTERNAL");
  });

  it("compile the helper_call query call realloc-safe", () => {
    const line = queryHelperCallLine(readFileSync(queryFile, "utf8"));

    const modes = run.planned
      .get(queryFile)
      ?.rewrites.filter(({ op, pos }) => op === "query" && pos.line === line)
      .map(({ mode }) => mode);

    expect(modes).toStrictEqual(["realloc-safe"]);
  });

  it("compile exactly the query calls of the query suite over a module-level literal into loops", () => {
    const written = hoistableQueryLines(readFileSync(queryFile, "utf8"));

    const { output } = moduleOf(run, queryFile);
    const planned = plannedLines(run, queryFile, ({ op }) => op === "query");

    expect(written).not.toHaveLength(0);
    expect(planned).toStrictEqual(written);
    expect(output?.text.split("resolveQueryTarget(")).toHaveLength(written.length + 1);
  });

  it("compile every each call over a storage list of the storage-list suite into loops", () => {
    const written = storageListLines(readFileSync(storageListFile, "utf8"));

    const kept = moduleOf(run, storageListFile).bails.filter(({ op }) => op === "each");
    const planned = plannedLines(
      run,
      storageListFile,
      (inlining) => inlining.op === "each" && inlining.arrayLiteral,
    );

    expect(written).not.toHaveLength(0);
    expect(planned).toStrictEqual(written);
    expect(kept).toStrictEqual([]);
  });

  it("rewrite the op call of every in-loop benchmark whose op and form have a rewrite", () => {
    const keys = rowCallKeys(run.planned.get(inLoopFile));

    expect(keys.toSorted()).toStrictEqual(ROW_CALL_KEYS.toSorted());
  });
});
