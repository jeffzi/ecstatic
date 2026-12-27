import { chmodSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { CompileError, compileBenchmarks } from "../../benchmarks/compile.js";
import { openSession, type Session } from "../../src/plugin/optimizer/session.js";
import { createProject, REPO_ROOT, removeTempDirs } from "../unit/plugin/tsconfig-fixtures.js";
import {
  BENCHMARK_CONFIG,
  benchmarkConfigProject,
  COMPILE_FAILURES,
  COMPILE_TIMEOUT_MS,
  loopCounts,
  moverSource,
  removeBenchmarkProjects,
} from "./fixtures.js";

/** A file no benchmark source compiles to, left in the output directory before a compile. */
const STALE = "stale.bench.js";

/** A callback the optimized compile rewrites into a row loop. */
const MOVE = "(e) => { e.Position.x += 1; }";

/**
 * Whether a read-only directory stops this process deleting its children: Windows ignores a
 * directory's read-only bit, and root ignores the mode.
 */
const CAN_LOCK_DIRECTORY = process.platform !== "win32" && process.getuid?.() !== 0;

/** The relative paths of the files under `dir` whose name ends with `extension`, sorted. */
function filesUnder(dir: string, extension: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(extension) && !path.endsWith(".d.ts"))
    .toSorted((a, b) => a.localeCompare(b));
}

describe("compileBenchmarks", () => {
  describe.each([
    { mode: "plain", loops: { eachCalls: 1, rowLoops: 0 } },
    { mode: "optimized", loops: { eachCalls: 0, rowLoops: 1 } },
  ] as const)("in $mode mode", ({ mode, loops }) => {
    let session: Session;
    let projectDir: string;
    let outDir: string;

    beforeAll(async () => {
      const config = benchmarkConfigProject(moverSource(MOVE));
      projectDir = dirname(config);
      outDir = createProject({ [STALE]: "" });
      session = await openSession(config);

      await compileBenchmarks(session, mode, outDir);
    }, COMPILE_TIMEOUT_MS);

    afterAll(async () => {
      await session.close();
      removeBenchmarkProjects();
      removeTempDirs();
    });

    it("keeps the each call in plain mode and turns it into a row loop in optimized mode", () => {
      const output = readFileSync(join(outDir, relative(REPO_ROOT, projectDir), "main.js"), "utf8");

      expect(loopCounts(output)).toStrictEqual(loops);
    });

    it("removes a file the sources do not compile to from the output directory", () => {
      expect(existsSync(join(outDir, STALE))).toBe(false);
    });
  });

  describe("on the benchmarks project in plain mode", () => {
    let session: Session;
    let outDir: string;

    beforeAll(async () => {
      session = await openSession(BENCHMARK_CONFIG);
      outDir = createProject({});

      await compileBenchmarks(session, "plain", outDir);
    }, COMPILE_TIMEOUT_MS);

    afterAll(async () => {
      await session.close();
      removeTempDirs();
    });

    it("writes every benchmark source as JavaScript", () => {
      const sources = filesUnder(join(REPO_ROOT, "benchmarks"), ".ts");

      const outputs = filesUnder(join(outDir, "benchmarks"), ".js");

      expect(outputs).toStrictEqual(sources.map((path) => path.replace(/\.ts$/u, ".js")));
    });
  });

  describe.each([
    { mode: "plain", label: "unset", value: undefined, generation: 1 },
    { mode: "plain", label: "set to 131", value: "131", generation: 131 },
    { mode: "optimized", label: "unset", value: undefined, generation: 1 },
    { mode: "optimized", label: "set to 131", value: "131", generation: 131 },
  ] as const)(
    "on the benchmarks project in $mode mode with BENCH_GENERATION $label",
    ({ mode, value, generation }) => {
      let session: Session;
      let outDir: string;

      beforeAll(async () => {
        vi.stubEnv("BENCH_GENERATION", value);
        session = await openSession(BENCHMARK_CONFIG);
        outDir = createProject({});

        await compileBenchmarks(session, mode, outDir);
      }, COMPILE_TIMEOUT_MS);

      afterAll(async () => {
        vi.unstubAllEnvs();
        await session.close();
        removeTempDirs();
      });

      it(`writes the generation module exporting generation ${String(generation)}`, async () => {
        const module: unknown = await import(
          pathToFileURL(join(outDir, "benchmarks", "generation.js")).href
        );

        expect(module).toHaveProperty("GENERATION", generation);
      });
    },
  );

  describe("when an output cannot be written", () => {
    let session: Session;

    beforeAll(async () => {
      session = await openSession(benchmarkConfigProject(moverSource(MOVE)));
    }, COMPILE_TIMEOUT_MS);

    afterAll(async () => {
      await session.close();
      removeBenchmarkProjects();
      removeTempDirs();
    });

    it(
      "rejects with CompileError naming the output directory",
      async () => {
        const outDir = join(createProject({ taken: "" }), "taken", "out");

        const compiled = compileBenchmarks(session, "plain", outDir);

        await expect(compiled).rejects.toThrow(CompileError);
        await expect(compiled).rejects.toThrow(outDir);
      },
      COMPILE_TIMEOUT_MS,
    );
  });

  describe.runIf(CAN_LOCK_DIRECTORY)("when the output directory cannot be emptied", () => {
    let session: Session;
    let parent: string;

    beforeAll(async () => {
      session = await openSession(benchmarkConfigProject(moverSource(MOVE)));
    }, COMPILE_TIMEOUT_MS);

    afterAll(async () => {
      chmodSync(parent, 0o755);
      await session.close();
      removeBenchmarkProjects();
      removeTempDirs();
    });

    it(
      "rejects with CompileError naming the output directory",
      async () => {
        parent = createProject({ [join("out", STALE)]: "" });
        const outDir = join(parent, "out");
        chmodSync(parent, 0o555);

        const compiled = compileBenchmarks(session, "plain", outDir);

        await expect(compiled).rejects.toThrow(CompileError);
        await expect(compiled).rejects.toThrow(`cannot empty ${outDir}`);
      },
      COMPILE_TIMEOUT_MS,
    );
  });

  describe("on a project whose source lies outside the repository", () => {
    let session: Session;
    let source: string;

    beforeAll(async () => {
      const dir = createProject({
        "tsconfig.json": {
          extends: BENCHMARK_CONFIG,
          compilerOptions: { types: [] },
          include: ["main.ts"],
        },
        "package.json": { type: "module" },
        "main.ts": "export const answer = 42;\n",
      });
      source = join(dir, "main.ts");
      session = await openSession(join(dir, "tsconfig.json"));
    }, COMPILE_TIMEOUT_MS);

    afterAll(async () => {
      await session.close();
      removeTempDirs();
    });

    it(
      "rejects with CompileError naming the source",
      async () => {
        const compiled = compileBenchmarks(session, "plain", createProject({}));

        await expect(compiled).rejects.toThrow(CompileError);
        await expect(compiled).rejects.toThrow(`${source} lies outside`);
      },
      COMPILE_TIMEOUT_MS,
    );
  });

  describe("in optimized mode on an each call the optimizer leaves alone by design", () => {
    let session: Session;

    beforeAll(async () => {
      const source = moverSource(MOVE).replace("each(movers,", "each([movers],");
      session = await openSession(benchmarkConfigProject(source));
    }, COMPILE_TIMEOUT_MS);

    afterAll(async () => {
      await session.close();
      removeBenchmarkProjects();
      removeTempDirs();
    });

    it(
      "rejects with CompileError locating the call",
      async () => {
        const compiled = compileBenchmarks(session, "optimized", createProject({}));

        await expect(compiled).rejects.toThrow(CompileError);
        await expect(compiled).rejects.toThrow("main.ts:11:3: ");
      },
      COMPILE_TIMEOUT_MS,
    );
  });

  describe.each(
    COMPILE_FAILURES.flatMap((failure) => failure.modes.map((mode) => ({ ...failure, mode }))),
  )("in $mode mode on a source with $label", ({ source, mode, diagnostic }) => {
    let session: Session;

    beforeAll(async () => {
      session = await openSession(benchmarkConfigProject(source));
    }, COMPILE_TIMEOUT_MS);

    afterAll(async () => {
      await session.close();
      removeBenchmarkProjects();
      removeTempDirs();
    });

    it(
      "rejects with CompileError carrying the diagnostic",
      async () => {
        const compiled = compileBenchmarks(session, mode, createProject({}));

        await expect(compiled).rejects.toThrow(CompileError);
        await expect(compiled).rejects.toThrow(diagnostic);
      },
      COMPILE_TIMEOUT_MS,
    );
  });
});
