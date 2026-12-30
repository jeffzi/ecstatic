import { chmodSync, existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { CompileError, compileBenchmarks } from "../../benchmarks/compile.js";
import { openSession, type Session } from "../../src/plugin/optimizer/session.js";
import { createProject, REPO_ROOT, removeTempDirs } from "../unit/plugin/tsconfig-fixtures.js";
import {
  BENCHMARK_CONFIG,
  benchmarkConfigProject,
  COMPILE_FAILURES,
  COMPILE_TIMEOUT_MS,
  loopCounts,
  MOVE,
  moverSource,
  removeBenchmarkProjects,
} from "./fixtures.js";

/** A file no benchmark source compiles to, left in the output directory before a compile. */
const STALE = "stale.bench.js";

/**
 * Whether a read-only directory stops this process deleting its children: Windows ignores a
 * directory's read-only bit, and root ignores the mode.
 */
const CAN_LOCK_DIRECTORY = process.platform !== "win32" && process.getuid?.() !== 0;

describe("compileBenchmarks", () => {
  describe.each([
    {
      mode: "plain",
      outcome: "keeps the each call",
      storages: "movers",
      loops: { eachCalls: 1, rowLoops: 0 },
    },
    {
      mode: "optimized",
      outcome: "turns the each call into a row loop",
      storages: "movers",
      loops: { eachCalls: 0, rowLoops: 1 },
    },
    {
      mode: "optimized",
      outcome: "keeps an each call over an array literal of one storage",
      storages: "[movers]",
      loops: { eachCalls: 1, rowLoops: 0 },
    },
    {
      mode: "optimized",
      outcome: "keeps an each call over an array literal of two storages",
      storages: "[movers, drifters]",
      loops: { eachCalls: 1, rowLoops: 0 },
    },
  ] as const)("in $mode mode, which $outcome", ({ mode, storages, loops }) => {
    let session: Session;
    let projectDir: string;
    let outDir: string;

    beforeAll(async () => {
      const config = benchmarkConfigProject(moverSource(MOVE, storages));
      projectDir = dirname(config);
      outDir = createProject({});
      session = await openSession(config);

      await compileBenchmarks(session, mode, outDir);
    }, COMPILE_TIMEOUT_MS);

    afterAll(async () => {
      await session.close();
      removeBenchmarkProjects();
      removeTempDirs();
    });

    it("writes the module with the expected loops", () => {
      const output = readFileSync(join(outDir, relative(REPO_ROOT, projectDir), "main.js"), "utf8");

      expect(loopCounts(output)).toStrictEqual(loops);
    });
  });

  describe("in plain mode on a source it accepts", () => {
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
      "removes a file the sources do not compile to from the output directory",
      async () => {
        const outDir = createProject({ [STALE]: "" });

        await compileBenchmarks(session, "plain", outDir);

        expect(existsSync(join(outDir, STALE))).toBe(false);
      },
      COMPILE_TIMEOUT_MS,
    );

    it(
      "rejects with CompileError naming the output it cannot write",
      async () => {
        const outDir = join(createProject({ taken: "" }), "taken", "out");

        const compiled = compileBenchmarks(session, "plain", outDir);

        await expect(compiled).rejects.toThrow(CompileError);
        await expect(compiled).rejects.toThrow(`cannot write ${outDir}`);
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

  describe.each(COMPILE_FAILURES)(
    "in $mode mode on a source with $label",
    ({ source, mode, diagnostic }) => {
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
    },
  );
});
