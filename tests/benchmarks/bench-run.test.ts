import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { beforeAll, describe, expect, it } from "vitest";

import { entityGen } from "../../src/ecstatic/entity-id.js";
import { packageBin } from "../package-bin.js";
import { REPO_ROOT, withTempProject } from "../unit/plugin/tsconfig-fixtures.js";
import { chromiumRequired } from "./chromium.js";
import { COMPILE_TIMEOUT_MS } from "./fixtures.js";

const COMPILE_ENTRY = join(REPO_ROOT, "scripts", "compile-bench.ts");
const TSX = packageBin("tsx", "tsx");
const TSC = packageBin("typescript", "tsc");
const REPSET = packageBin("repset", "repset");

/** The directory both compiles write under, one subdirectory per compile. */
const BENCH_DIR = join(REPO_ROOT, ".bench");

const MODES = ["plain", "optimized"] as const;
type Mode = (typeof MODES)[number];

/** The generation the compiles below build their worlds at, set through `BENCH_GENERATION`. */
const GENERATION = 131;

const BENCH = "iteration/helper_call";

/**
 * Whether to run the Chromium case: wherever repset's Chromium headless shell build is installed,
 * and always on CI, which installs it, so a CI runner without the build fails the case instead of
 * skipping it.
 */
const RUN_UNDER_CHROMIUM = chromiumRequired();

/**
 * A module preloaded into every Node process the compile entry starts, through `NODE_OPTIONS`. It
 * appends the path of each file written under `PROBE_OUT_DIR` to the file `PROBE_WRITES` names.
 */
const PROBE_SOURCE = `
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

const { appendFileSync, writeFileSync } = fs;
const { PROBE_WRITES, PROBE_OUT_DIR } = process.env;

fs.writeFileSync = (file, ...rest) => {
  if (String(file).startsWith(PROBE_OUT_DIR)) appendFileSync(PROBE_WRITES, file + "\\n");
  return writeFileSync(file, ...rest);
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
 * @param generation - The entry's `BENCH_GENERATION`, unset when absent.
 * @returns The entry's exit status and output, and every write under `.bench/`.
 * @throws Error when the entry cannot start, or the probe or its log cannot be written or read.
 */
function runCompile(args: readonly string[], generation?: string): CompileRun {
  return withTempProject({ "probe.mjs": PROBE_SOURCE, "writes.log": "" }, (dir) => {
    const writes = join(dir, "writes.log");
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_OPTIONS: `${process.env["NODE_OPTIONS"] ?? ""} --import ${pathToFileURL(join(dir, "probe.mjs")).href}`,
      PROBE_WRITES: writes,
      PROBE_OUT_DIR: BENCH_DIR,
    };
    delete env["BENCH_GENERATION"];
    if (generation !== undefined) {
      env["BENCH_GENERATION"] = generation;
    }

    const result = spawnSync(process.execPath, [TSX, COMPILE_ENTRY, ...args], {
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
 * Runs `repset --once` over the optimized compile on Chromium, keeping the one benchmark.
 *
 * @returns repset's exit status and output.
 * @throws Error when repset cannot start.
 */
function runRepsetOnce(): ProcessRun {
  const config = join(REPO_ROOT, "repset.optimized.config.ts");
  const result = spawnSync(
    process.execPath,
    [REPSET, "--config", config, "--once", "--runtime", "chromium", "--filter", `^${BENCH}$`],
    { cwd: REPO_ROOT, encoding: "utf8" },
  );
  if (result.error !== undefined) {
    throw result.error;
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/**
 * Runs `task bench-optimized` with `--once` on Node, keeping the one benchmark.
 *
 * The task starts repset by its bin name, as a user does. The filter carries no anchors: Windows
 * needs a shell to start `mise`, and `cmd` drops a `^`.
 *
 * @returns The task's exit status and output.
 * @throws Error when mise cannot start.
 */
function runTaskOnce(): ProcessRun {
  const result = spawnSync(
    "mise",
    [
      "exec",
      "--",
      "task",
      "bench-optimized",
      "--",
      "--once",
      "--runtime",
      "node",
      "--filter",
      BENCH,
    ],
    { cwd: REPO_ROOT, encoding: "utf8", shell: process.platform === "win32" },
  );
  if (result.error !== undefined) {
    throw result.error;
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** The path of the compiled output of the benchmark source `name` under the `mode` compile. */
function compiledPath(run: CompileRun, mode: Mode, name: string): string {
  const file = join(BENCH_DIR, mode, "benchmarks", name);
  if (!run.writes.includes(file)) {
    throw new Error(`the compile did not write ${file}:\n${run.stderr}`);
  }
  return file;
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

  /** The run of the `mode` compile. */
  function runOf(mode: Mode): CompileRun {
    const run = runs.get(mode);
    if (run === undefined) throw new Error(`no ${mode} compile ran`);
    return run;
  }

  beforeAll(() => {
    for (const mode of MODES) {
      runs.set(mode, runCompile([mode], String(GENERATION)));
    }
  }, 2 * COMPILE_TIMEOUT_MS);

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

  it.runIf(RUN_UNDER_CHROMIUM)(
    "runs a benchmark of the optimized compile to completion under repset --once on Chromium",
    () => {
      const run = runRepsetOnce();

      expect(
        { status: run.status, ranBench: run.stdout.includes(BENCH) },
        `repset printed:\n${run.stdout}${run.stderr}`,
      ).toStrictEqual({ status: 0, ranBench: true });
    },
    COMPILE_TIMEOUT_MS,
  );
});

describe("task bench-optimized", () => {
  it(
    "runs a benchmark to completion on Node",
    () => {
      const run = runTaskOnce();

      // task echoes the filter, so the benchmark's name alone does not show that repset ran it.
      expect(
        {
          status: run.status,
          finished: `${run.stdout}${run.stderr}`.includes(`ok ${BENCH} on node`),
        },
        `the task printed:\n${run.stdout}${run.stderr}`,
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
  it("exits 1 naming the value on stderr, before writing any output", () => {
    const run = runCompile(["plain"], "banana");

    expect({ status: run.status, stdout: run.stdout, writes: run.writes }).toStrictEqual({
      status: 1,
      stdout: "",
      writes: [],
    });
    expect(run.stderr).toContain('"banana"');
  });
});
