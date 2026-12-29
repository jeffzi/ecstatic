import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";

import { afterAll, afterEach, assert, beforeAll, describe, expect, it } from "vitest";

import { buildPackageCopy, buildProjects, projectsOf } from "./build-projects.js";
import { packageBin } from "./package-bin.js";

const ROOT = resolve(import.meta.dirname, "..");

const PLUGIN_DIR = join(ROOT, "src", "plugin");

const NODE_TYPES_DIR = join("node_modules", "@types", "node");

/** How long building a copy of the package may take on a slow CI runner. */
const BUILD_TIMEOUT_MS = 60_000;

/** The absolute paths of every file `tsc` compiles for the project at `tsconfig` under `cwd`. */
function compiledFiles(tsconfig: string, cwd: string): string[] {
  const stdout = execFileSync(
    process.execPath,
    [packageBin("typescript", "tsc"), "--listFilesOnly", "-p", tsconfig],
    { cwd, encoding: "utf8" },
  );
  return stdout
    .split(/\r?\n/)
    .filter((line) => line !== "")
    .map((file) => resolve(file));
}

/** The paths, relative to `dir`, of every TypeScript module under `dir`. */
function modulesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((file) =>
    file.endsWith(".ts"),
  );
}

/**
 * The files among `files` that are neither under the tree `dir` nor installed dependencies: a
 * sibling tree, or the package's own `dist/` that a self-import by package name resolves to.
 */
function outsideTree(files: readonly string[], dir: string): string[] {
  const dependencies = `${sep}node_modules${sep}`;
  return files.filter((file) => !file.startsWith(dir + sep) && !file.includes(dependencies));
}

/** Narrows a parsed JSON value to an object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Every file path the package's `exports` map names, relative to the package root. */
function exportTargets(): string[] {
  const manifest: unknown = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  assert(isRecord(manifest) && isRecord(manifest["exports"]));
  return Object.values(manifest["exports"]).flatMap((conditions) => {
    assert(isRecord(conditions));
    return Object.values(conditions).map(String);
  });
}

describe("build", () => {
  describe("a built copy of the package", () => {
    let copy = "";

    beforeAll(() => {
      copy = mkdtempSync(join(realpathSync.native(tmpdir()), "ecstatic-build-"));
      buildPackageCopy(copy);
    }, BUILD_TIMEOUT_MS);

    afterAll(() => {
      rmSync(copy, { recursive: true, force: true });
    });

    it("compiles the runtime project without the Node types", () => {
      const runtime = join(copy, "src", "ecstatic");

      const files = compiledFiles("tsconfig.build.json", copy);

      expect(files).toContain(join(runtime, "index.ts"));
      expect(files.filter((file) => file.includes(NODE_TYPES_DIR))).toStrictEqual([]);
    });

    it("compiles every plugin module and nothing else of the package for the plugin project", () => {
      const plugin = join(copy, "src", "plugin");

      const files = compiledFiles("tsconfig.build-plugin.json", copy);

      const compiled = new Set(files);
      const missing = modulesUnder(PLUGIN_DIR).filter((rel) => !compiled.has(join(plugin, rel)));
      expect(missing).toStrictEqual([]);
      expect(outsideTree(files, plugin)).toStrictEqual([]);
    });

    it("holds every file the package exports", () => {
      const missing = exportTargets().filter((target) => !existsSync(join(copy, target)));

      expect(missing).toStrictEqual([]);
    });
  });

  describe("build projects", () => {
    it.each(["npx tsc -p tsconfig.build.json --noEmit", "npx tsc --build"])(
      "reject a build that runs %s, naming the command",
      (command) => {
        expect(() => projectsOf(["npx tsc -p tsconfig.build.json", command])).toThrow(command);
      },
    );

    describe("of a package", () => {
      let dir = "";

      afterEach(() => {
        rmSync(dir, { recursive: true, force: true });
      });

      it("are read from its build task", () => {
        dir = mkdtempSync(join(realpathSync.native(tmpdir()), "ecstatic-projects-"));
        const taskfile = `tasks:
  build:
    cmds:
      - "{{.MISE}} npx tsc -p a.json"
      - "{{.MISE}} npx tsc -p b.json"

  test:
    cmds:
      - "{{.MISE}} npx vitest"
`;
        writeFileSync(join(dir, "Taskfile.yml"), taskfile);

        const projects = buildProjects(dir);

        expect(projects).toStrictEqual(["a.json", "b.json"]);
      });

      it("rejects a build task item that mise does not run, naming the item", () => {
        dir = mkdtempSync(join(realpathSync.native(tmpdir()), "ecstatic-projects-"));
        const taskfile = `tasks:
  build:
    cmds:
      - "{{.MISE}} npx tsc -p a.json"
      - npx rollup
`;
        writeFileSync(join(dir, "Taskfile.yml"), taskfile);

        expect(() => buildProjects(dir)).toThrow("npx rollup");
      });

      it("rejects a Taskfile without a build task", () => {
        dir = mkdtempSync(join(realpathSync.native(tmpdir()), "ecstatic-projects-"));
        writeFileSync(join(dir, "Taskfile.yml"), "tasks:\n");

        expect(() => buildProjects(dir)).toThrow(/build/u);
      });
    });
  });
});
