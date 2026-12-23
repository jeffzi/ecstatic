import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { entityGen } from "../../src/ecstatic/entity-id.js";
import { packageBin } from "../package-bin.js";
import { ROW_LOOP } from "../unit/optimizer/printed.js";
import { REPO_ROOT, withTempProject } from "../unit/plugin/tsconfig-fixtures.js";
import {
  advanceCall,
  benchmarkTreeWith,
  COMPILE_FAILURES,
  COMPILE_TIMEOUT_MS,
  loopCounts,
  removeBenchmarkProjects,
} from "./fixtures.js";
import { chromiumRequired, realBunRequired } from "./real-bun.js";

const COMPILE_ENTRY = join(REPO_ROOT, "scripts", "compile-bench.ts");
const TSX = packageBin("tsx", "tsx");
const TSC = packageBin("typescript", "tsc");
const REPSET = packageBin("repset", "repset");

/** The directory both compiles write under, one subdirectory per compile. */
const BENCH_DIR = join(REPO_ROOT, ".bench");

const MODES = ["plain", "optimized"] as const;
type Mode = (typeof MODES)[number];

/** The repset config that runs each compile's suites. */
const CONFIGS: Record<Mode, string> = {
  plain: join(REPO_ROOT, "repset.config.ts"),
  optimized: join(REPO_ROOT, "repset.optimized.config.ts"),
};

/** The npm script that compiles each mode's suites, then runs repset on them. */
const SCRIPTS: Record<Mode, string> = { plain: "bench", optimized: "bench-optimized" };

/** The generation the compiles below build their worlds at, set through `BENCH_GENERATION`. */
const GENERATION = 131;

const BENCH = "iteration/helper_call";
const BENCH_FILTER = `^${BENCH}$`;

/**
 * Whether to run the real-Bun case: wherever Bun is installed, and always on CI, which installs it,
 * so a CI runner without Bun fails the case instead of skipping it.
 */
const RUN_UNDER_BUN = realBunRequired();
/**
 * Whether to run the Chromium cases: wherever repset's Chromium headless shell build is installed,
 * and always on CI, which installs it, so a CI runner without the build fails the cases instead of
 * skipping them.
 */
const RUN_UNDER_CHROMIUM = chromiumRequired();

/** The message every output write the probe refuses fails with. */
const REFUSED_WRITE = "EACCES: permission denied";

/**
 * A module preloaded into every Node process the compile entry starts, through `NODE_OPTIONS`.
 *
 * It wraps `node:fs`'s file writes: a write under `PROBE_OUT_DIR` is appended to the file
 * `PROBE_WRITES` names, and when `PROBE_REFUSE_WRITES` is set, it fails instead, as a write to a
 * read-only directory does. The refusal leaves the path out of its message, so a path on stderr
 * comes from the compile's own error.
 */
const PROBE_SOURCE = `
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { fileURLToPath } from "node:url";

const { appendFileSync } = fs;
const { PROBE_WRITES, PROBE_OUT_DIR, PROBE_REFUSE_WRITES } = process.env;

function refusal(file) {
  const path = file instanceof URL ? fileURLToPath(file) : String(file);
  if (!path.startsWith(PROBE_OUT_DIR)) return undefined;
  appendFileSync(PROBE_WRITES, path + "\\n");
  if (PROBE_REFUSE_WRITES === undefined) return undefined;
  return Object.assign(new Error("${REFUSED_WRITE}"), { code: "EACCES" });
}

const { writeFileSync, writeFile } = fs;
const writeFilePromise = fs.promises.writeFile;
fs.writeFileSync = (file, ...rest) => {
  const error = refusal(file);
  if (error !== undefined) throw error;
  return writeFileSync(file, ...rest);
};
fs.writeFile = (file, ...rest) => {
  const error = refusal(file);
  if (error !== undefined) return process.nextTick(rest.at(-1), error);
  return writeFile(file, ...rest);
};
fs.promises.writeFile = async (file, ...rest) => {
  const error = refusal(file);
  if (error !== undefined) throw error;
  return writeFilePromise(file, ...rest);
};
syncBuiltinESMExports();
`;

/** What a process printed and how it exited. */
interface ProcessRun {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** What a run of the compile entry printed, and which outputs it wrote under `.bench/`. */
interface CompileRun extends ProcessRun {
  writes: string[];
}

/** The non-empty lines of `file`. */
function readLines(file: string): string[] {
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line !== "");
}

/**
 * Runs `tsx scripts/compile-bench.ts` with `args`, the probe preloaded into every Node process it
 * starts.
 *
 * @param args - Command-line arguments for the entry.
 * @param options - `refuseWrites` makes every write under `.bench/` fail; `entry` runs another copy
 * of `scripts/compile-bench.ts`; `generation` is the entry's `BENCH_GENERATION`, unset when absent.
 * @returns The entry's exit status and output, and every write under `.bench/`.
 * @throws Error when the entry cannot start, or the probe or its log cannot be written or read.
 */
function runCompile(
  args: readonly string[],
  options: { refuseWrites?: boolean; entry?: string; generation?: string } = {},
): CompileRun {
  return withTempProject({ "probe.mjs": PROBE_SOURCE, "writes.log": "" }, (dir) => {
    const writes = join(dir, "writes.log");
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_OPTIONS: `${process.env["NODE_OPTIONS"] ?? ""} --import ${pathToFileURL(join(dir, "probe.mjs")).href}`,
      PROBE_WRITES: writes,
      PROBE_OUT_DIR: BENCH_DIR,
    };
    if (options.refuseWrites === true) {
      env["PROBE_REFUSE_WRITES"] = "1";
    }
    delete env["BENCH_GENERATION"];
    if (options.generation !== undefined) {
      env["BENCH_GENERATION"] = options.generation;
    }

    const result = spawnSync(process.execPath, [TSX, options.entry ?? COMPILE_ENTRY, ...args], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      env,
    });
    if (result.error !== undefined) {
      throw result.error;
    }
    return {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
      writes: readLines(writes),
    };
  });
}

/**
 * Runs `repset --once` over the `mode` compile on `runtime`, keeping the one benchmark.
 *
 * @param mode - The compile whose suites repset runs.
 * @param runtime - The runtime repset runs the benchmark on.
 * @returns repset's exit status and output.
 * @throws Error when repset cannot start.
 */
function runRepsetOnce(mode: Mode, runtime: "node" | "bun" | "chromium"): ProcessRun {
  const result = spawnSync(
    process.execPath,
    [REPSET, "--config", CONFIGS[mode], "--once", "--runtime", runtime, "--filter", BENCH_FILTER],
    { cwd: REPO_ROOT, encoding: "utf8" },
  );
  if (result.error !== undefined) {
    throw result.error;
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/**
 * Runs the `mode` compile's npm script with `--once` on Node, keeping the one benchmark.
 *
 * The script starts repset by its bin name, as a user does. The filter carries no anchors: Windows
 * needs a shell to start `npm`, and `cmd` drops a `^`.
 *
 * @param mode - The compile whose script runs.
 * @returns The script's exit status and output.
 * @throws Error when mise cannot start.
 */
function runScriptOnce(mode: Mode): ProcessRun {
  const result = spawnSync(
    "mise",
    ["exec", "--", "task", SCRIPTS[mode], "--", "--once", "--runtime", "node", "--filter", BENCH],
    { cwd: REPO_ROOT, encoding: "utf8", shell: process.platform === "win32" },
  );
  if (result.error !== undefined) {
    throw result.error;
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** Asserts repset ran the benchmark and exited 0, showing its stderr when it did not. */
function expectRan(run: ProcessRun): void {
  expect(
    { status: run.status, ranBench: run.stdout.includes(BENCH) },
    `repset printed:\n${run.stdout}${run.stderr}`,
  ).toStrictEqual({ status: 0, ranBench: true });
}

/**
 * The path of the compiled output of the benchmark source `name` under the `mode` compile.
 *
 * @throws Error, carrying the compile's stderr, when `run` did not write it.
 */
function compiledPath(run: CompileRun, mode: Mode, name: string): string {
  const file = join(BENCH_DIR, mode, "benchmarks", name);
  if (!run.writes.includes(file)) {
    throw new Error(`the compile did not write ${file}:\n${run.stderr}`);
  }
  return file;
}

/** The index of the bracket that closes the `pair[0]` at `open` in `text`, or -1 when none does. */
function closingBracket(text: string, open: number, pair: "()" | "{}"): number {
  let depth = 0;
  for (let index = open; index < text.length; index++) {
    if (text[index] === pair[0]) depth++;
    if (text[index] === pair[1]) depth--;
    if (depth === 0) return index;
  }
  return -1;
}

/** Whether `index` in `text` sits inside the arguments of the nearest `each(` call before it. */
function insideEachCall(text: string, index: number): boolean {
  const each = text.lastIndexOf("each(", index);
  return each !== -1 && closingBracket(text, each + "each".length, "()") > index;
}

/** Whether `index` in `text` sits inside the body of the nearest row loop before it. */
function insideRowLoop(text: string, index: number): boolean {
  const loop = text.lastIndexOf(ROW_LOOP, index);
  if (loop === -1) return false;
  const header = closingBracket(text, loop + "for ".length, "()");
  const body = text.indexOf("{", header);
  return body !== -1 && closingBracket(text, body, "{}") > index;
}

/** The `ecstatic` package specifiers `text` imports from, sorted. */
function ecstaticImports(text: string): string[] {
  const specifiers = Array.from(
    text.matchAll(/from\s+"(ecstatic(?:\/[^"]*)?)"/gu),
    (match) => match[1] ?? "",
  );
  return [...new Set(specifiers)].toSorted((a, b) => a.localeCompare(b));
}

/** Narrows a compiled helpers module to one exporting `makeThroughputWorld`. */
function hasThroughputWorld(
  module: unknown,
): module is { makeThroughputWorld: () => { tracked: number[] } } {
  return (
    typeof module === "object" &&
    module !== null &&
    "makeThroughputWorld" in module &&
    typeof module.makeThroughputWorld === "function"
  );
}

/**
 * Builds the runtime into `dist/`, which the compiled suites' `import "ecstatic"` resolves to through
 * the package's exports, so a run never measures a build older than the sources.
 */
function buildRuntime(): void {
  const result = spawnSync(process.execPath, [TSC, "-p", "tsconfig.build.json"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  if (result.status !== 0) {
    throw new Error(
      `the runtime build exited with ${String(result.status)}:\n${result.stdout}${result.stderr}`,
    );
  }
}

// Every compile entry loads the runtime from `dist/`, and a fresh checkout holds none.
beforeAll(() => {
  buildRuntime();
}, COMPILE_TIMEOUT_MS);

describe("scripts/compile-bench.ts", () => {
  const runs = new Map<Mode, CompileRun>();

  /** The run of the `mode` compile; throws when `beforeAll` did not make it. */
  function runOf(mode: Mode): CompileRun {
    const run = runs.get(mode);
    if (run === undefined) throw new Error(`no ${mode} compile ran`);
    return run;
  }

  beforeAll(() => {
    for (const mode of MODES) {
      runs.set(mode, runCompile([mode], { generation: String(GENERATION) }));
    }
  }, 2 * COMPILE_TIMEOUT_MS);

  it.each(MODES)("resolves the %s compile's imports to the runtime built in dist", (mode) => {
    const resolveFromOutput = createRequire(
      compiledPath(runOf(mode), mode, "iteration.bench.js"),
    ).resolve;

    const resolved = ["ecstatic", "ecstatic/internal"].map((specifier) =>
      resolveFromOutput(specifier),
    );

    expect(resolved).toStrictEqual([
      join(REPO_ROOT, "dist", "index.js"),
      join(REPO_ROOT, "dist", "internal.js"),
    ]);
  });

  it.each(MODES)(
    "builds the %s compile's worlds with every tracked id at BENCH_GENERATION",
    async (mode) => {
      const helpers: unknown = await import(
        pathToFileURL(compiledPath(runOf(mode), mode, "helpers.js")).href
      );
      if (!hasThroughputWorld(helpers)) {
        throw new Error("the compiled helpers export no makeThroughputWorld");
      }

      const { tracked } = helpers.makeThroughputWorld();

      expect(new Set(tracked.map((id) => entityGen(id)))).toStrictEqual(new Set([GENERATION]));
    },
  );

  it.runIf(RUN_UNDER_CHROMIUM).each(MODES)(
    "runs a benchmark of the %s compile to completion under repset --once on Chromium",
    (mode) => {
      const run = runRepsetOnce(mode, "chromium");

      expectRan(run);
    },
    COMPILE_TIMEOUT_MS,
  );

  describe("optimized", () => {
    it("compiles every each call of the systems to a row loop", () => {
      const source = loopCounts(readFileSync(join(REPO_ROOT, "benchmarks", "systems.ts"), "utf8"));

      const output = loopCounts(
        readFileSync(compiledPath(runOf("optimized"), "optimized", "systems.js"), "utf8"),
      );

      expect(output).toStrictEqual({ eachCalls: 0, rowLoops: source.rowLoops + source.eachCalls });
    });

    it("compiles the each call of the helper_call benchmark to a row loop", () => {
      const text = readFileSync(
        compiledPath(runOf("optimized"), "optimized", "iteration.bench.js"),
        "utf8",
      );
      const call = advanceCall(text);

      expect({
        insideEachCall: insideEachCall(text, call),
        insideRowLoop: insideRowLoop(text, call),
      }).toStrictEqual({
        insideEachCall: false,
        insideRowLoop: true,
      });
    });

    it.each(["iteration.bench.js", "systems.js"])(
      "keeps the imports of %s on the ecstatic package",
      (name) => {
        const text = readFileSync(compiledPath(runOf("optimized"), "optimized", name), "utf8");

        expect(ecstaticImports(text)).toStrictEqual(["ecstatic", "ecstatic/internal"]);
      },
    );

    it(
      "runs a benchmark to completion under repset --once on Node",
      () => {
        const run = runRepsetOnce("optimized", "node");

        expectRan(run);
      },
      COMPILE_TIMEOUT_MS,
    );

    it.runIf(RUN_UNDER_BUN)(
      "runs a benchmark to completion under repset --once on real Bun",
      () => {
        const run = runRepsetOnce("optimized", "bun");

        expectRan(run);
      },
      COMPILE_TIMEOUT_MS,
    );
  });
});

describe("task bench", () => {
  it.each(MODES)(
    "runs a benchmark of the %s compile to completion on Node",
    (mode) => {
      const run = runScriptOnce(mode);

      // task echoes the filter, so the benchmark's name alone does not show that repset ran it.
      expect(
        {
          status: run.status,
          finished: `${run.stdout}${run.stderr}`.includes(`ok ${BENCH} on node`),
        },
        `the script printed:\n${run.stdout}${run.stderr}`,
      ).toStrictEqual({ status: 0, finished: true });
    },
    COMPILE_TIMEOUT_MS,
  );
});

describe("scripts/compile-bench.ts with an argument naming no compile", () => {
  it("exits 2 naming the argument on stderr only", () => {
    const run = runCompile(["banana"]);

    expect({ status: run.status, stdout: run.stdout, writes: run.writes }).toStrictEqual({
      status: 2,
      stdout: "",
      writes: [],
    });
    expect(run.stderr).toContain("banana");
  });
});

describe("scripts/compile-bench.ts with BENCH_GENERATION naming no generation", () => {
  it.each(MODES)("exits 1 in the %s compile before writing any output", (mode) => {
    const run = runCompile([mode], { generation: "banana" });

    expect({ status: run.status, stdout: run.stdout, writes: run.writes }).toStrictEqual({
      status: 1,
      stdout: "",
      writes: [],
    });
  });

  it("names the variable and the value it held on stderr", () => {
    const run = runCompile(["plain"], { generation: "banana" });

    expect(run.stderr).toContain("BENCH_GENERATION");
    expect(run.stderr).toContain('"banana"');
  });
});

describe.each(COMPILE_FAILURES)(
  "scripts/compile-bench.ts optimized on a benchmark source with $label",
  ({ source, diagnostic }) => {
    let run: CompileRun;

    beforeAll(() => {
      run = runCompile(["optimized"], { entry: benchmarkTreeWith(source) });
    }, COMPILE_TIMEOUT_MS);

    afterAll(() => {
      removeBenchmarkProjects();
    });

    it("exits 1, printing the cause on stderr only", () => {
      expect({ status: run.status, stdout: run.stdout }).toStrictEqual({ status: 1, stdout: "" });
      expect(run.stderr).toContain(diagnostic);
    });
  },
);

describe("scripts/compile-bench.ts optimized when an output cannot be written", () => {
  it(
    "exits 1, printing the cause on stderr only",
    () => {
      const failed = runCompile(["optimized"], { refuseWrites: true });

      expect({ status: failed.status, stdout: failed.stdout }).toStrictEqual({
        status: 1,
        stdout: "",
      });
      expect(failed.stderr).toContain(REFUSED_WRITE);
    },
    COMPILE_TIMEOUT_MS,
  );

  it(
    "names the output it could not write on stderr",
    () => {
      const failed = runCompile(["optimized"], { refuseWrites: true });

      expect(failed.writes).not.toStrictEqual([]);
      expect(failed.stderr).toContain(failed.writes[0]);
    },
    COMPILE_TIMEOUT_MS,
  );
});
