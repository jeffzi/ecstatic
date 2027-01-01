import { chmodSync, existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  CompileError,
  compileBenchmarks,
  GenerationError,
  parseGeneration,
} from "../../benchmarks/compile.js";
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
      loops: { eachCalls: 1, rowLoops: 0 },
    },
    {
      mode: "optimized",
      outcome: "turns the each call into a row loop",
      loops: { eachCalls: 0, rowLoops: 1 },
    },
  ] as const)("in $mode mode, which $outcome", ({ mode, loops }) => {
    let session: Session;
    let projectDir: string;
    let outDir: string;

    beforeAll(async () => {
      const config = benchmarkConfigProject(moverSource(MOVE));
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

describe("parseGeneration", () => {
  it("returns generation 1 when the variable is unset", () => {
    const generation = parseGeneration(undefined);

    expect(generation).toBe(1);
  });

  const validCases: { raw: string; expected: number }[] = [
    { raw: "1", expected: 1 },
    { raw: "1023", expected: 1023 },
  ];

  it.each(validCases)("reads $raw as generation $expected", ({ raw, expected }) => {
    const generation = parseGeneration(raw);

    expect(generation).toBe(expected);
  });

  describe("when the value is not an integer from 1 to 1023", () => {
    const invalidCases: { label: string; raw: string }[] = [
      { label: "an empty string", raw: "" },
      { label: "zero", raw: "0" },
      { label: "a negative integer", raw: "-3" },
      { label: "an integer above 1023", raw: "1024" },
      { label: "digits with trailing junk", raw: "131x" },
    ];

    it.each(invalidCases)("throws GenerationError for $label", ({ raw }) => {
      expect(() => parseGeneration(raw)).toThrow(GenerationError);
    });

    it("names the value it rejects", () => {
      expect(() => parseGeneration("banana")).toThrow('"banana"');
    });
  });
});
