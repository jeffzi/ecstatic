import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";

import ecstatic from "../../../src/plugin/vite.js";
import { locate } from "../optimizer/locate.js";
import { ASYNC_CALL, MAIN_FILE, MAIN_SOURCE, mainProject } from "../optimizer/main-project.js";
import { ROW_LOOP } from "../optimizer/printed.js";
import { projectPath, RUNTIME_TSCONFIG, SPAWN_TIMEOUT_MS } from "../optimizer/project.js";
import { createProject, removeTempDirs } from "./tsconfig-fixtures.js";
import { type Host, startPlugin, transformCollecting, viteId } from "./vite-host.js";

/** The tsconfig holding the project's program; the root `tsconfig.json` only references it. */
const APP_TSCONFIG = "tsconfig.app.json";

/** A program module whose text on disk holds no ecstatic call. */
const HANDED_FILE = "app/handed.ts";

/** A module the app tsconfig excludes, so the program does not hold it. */
const EXCLUDED_FILE = "app/excluded.ts";

/** The tsconfig whose program holds only declaration files, one of each kind. */
const AMBIENT_TSCONFIG = "tsconfig.ambient.json";

/** A module with no ecstatic call. */
const PLAIN_SOURCE = "export const banana = 1;\n";

/** The `each` call {@link UNTYPED_SOURCE} adds. */
const UNTYPED_CALL = "each(untyped";

/** {@link MAIN_SOURCE} with one more `each` call, over a storage typed without its archetype. */
const UNTYPED_SOURCE = `${MAIN_SOURCE}declare const untyped: Storage;

${UNTYPED_CALL}, (e) => {
    void e.id;
});
`;

/** The main project, its program held by {@link APP_TSCONFIG}, which the root `tsconfig.json` references. */
function pluginProject(): Record<string, unknown> {
  return {
    ...mainProject({
      [HANDED_FILE]: "export {};\n",
      [EXCLUDED_FILE]: MAIN_SOURCE,
    }),
    "ambient/one.d.ts": "export {};\n",
    "ambient/two.d.mts": "export {};\n",
    "ambient/three.d.cts": "export {};\n",
    "ambient/four.d.css.ts": "export {};\n",
    [AMBIENT_TSCONFIG]: { extends: "./tsconfig.base.json", include: ["ambient"] },
    "tsconfig.json": { files: [], references: [{ path: `./${APP_TSCONFIG}` }] },
    "tsconfig.base.json": RUNTIME_TSCONFIG,
    [APP_TSCONFIG]: { extends: "./tsconfig.base.json", exclude: [EXCLUDED_FILE] },
  };
}

/** Creates the plugin from `options` without checking their type, as a JavaScript config would. */
function createUnchecked(options: unknown): void {
  Reflect.apply(ecstatic, undefined, [options]);
}

let root: string;
beforeAll(() => {
  root = createProject(pluginProject());
});

afterAll(() => {
  removeTempDirs();
});

describe("ecstatic() for Vite", () => {
  describe("when created", () => {
    it.each<{ name: string; options: object; key: string }>([
      { name: "an unknown key", options: { banana: true }, key: "banana" },
      { name: "a key every object inherits", options: { constructor: true }, key: "constructor" },
      { name: "a strict that is not a boolean", options: { strict: "yes" }, key: "strict" },
      { name: "a project that is not a string", options: { project: 42 }, key: "project" },
    ])("throws naming $key and listing the valid keys when given $name", ({ options, key }) => {
      const create = () => {
        createUnchecked(options);
      };

      expect(create).toThrow(TypeError);
      expect(create).toThrow(`"${key}"`);
      expect(create).toThrow("project");
      expect(create).toThrow("strict");
    });
  });

  describe("when the project option names the tsconfig", () => {
    let host: Host;

    beforeAll(async () => {
      host = await startPlugin(root, ecstatic({ project: APP_TSCONFIG }));
    }, SPAWN_TIMEOUT_MS);

    afterAll(() => host.close());

    it("returns the rewrite of the text Vite hands it, with a source map of that text", async () => {
      const result = await host.transform(MAIN_SOURCE, viteId(root, HANDED_FILE));

      expect(result).toStrictEqual({
        code: expect.stringContaining(ROW_LOOP),
        map: expect.objectContaining({ sourcesContent: [MAIN_SOURCE] }),
      });
    });

    it("returns nothing for a program module with no site to rewrite", async () => {
      const result = await host.transform(PLAIN_SOURCE, viteId(root, HANDED_FILE));

      expect(result).toBeUndefined();
    });

    it("passes through a program module's id with a query", async () => {
      const result = await host.transform(MAIN_SOURCE, `${viteId(root, MAIN_FILE)}?raw`);

      expect(result).toBeUndefined();
    });

    it("passes through a module outside the program", async () => {
      const result = await host.transform(MAIN_SOURCE, viteId(root, EXCLUDED_FILE));

      expect(result).toBeUndefined();
    });

    it("warns of a warning bail alone, at its file, line, and column", async () => {
      const { line, column } = locate(projectPath(root, HANDED_FILE), UNTYPED_SOURCE, ASYNC_CALL);

      const { logs } = await transformCollecting(host, UNTYPED_SOURCE, viteId(root, HANDED_FILE));

      expect(logs).toStrictEqual([
        expect.objectContaining({
          loc: { file: viteId(root, HANDED_FILE), line, column: column - 1 },
        }),
      ]);
    });
  });

  describe("when strict", () => {
    let host: Host;

    beforeAll(async () => {
      host = await startPlugin(root, ecstatic({ project: APP_TSCONFIG, strict: true }));
    }, SPAWN_TIMEOUT_MS);

    afterAll(() => host.close());

    it("fails the transform of a module with bails, listing every bail it reports", async () => {
      const file = projectPath(root, HANDED_FILE);
      const [first, second] = [ASYNC_CALL, UNTYPED_CALL].map((call) => {
        const { line, column } = locate(file, UNTYPED_SOURCE, call);
        return `${viteId(root, HANDED_FILE)}:${line}:${column}: `;
      });

      const transforming = host.transform(UNTYPED_SOURCE, viteId(root, HANDED_FILE));

      await expect(transforming).rejects.toThrow(first);
      await expect(transforming).rejects.toThrow(second);
    });
  });

  describe("when the default tsconfig's program holds no source files", () => {
    let host: Host;

    beforeAll(async () => {
      host = await startPlugin(root, ecstatic());
    }, SPAWN_TIMEOUT_MS);

    afterAll(() => host.close());

    it("warns once, naming the tsconfig, when a watch build starts a rebuild", async () => {
      await host.buildStart();

      expect(host.warnings).toStrictEqual([expect.stringContaining(join(root, "tsconfig.json"))]);
    });
  });

  it(
    "warns that a program of declaration files only holds no source files",
    async () => {
      const host = await startPlugin(root, ecstatic({ project: AMBIENT_TSCONFIG }));
      onTestFinished(() => host.close());

      const { warnings } = host;

      expect(warnings).toStrictEqual([expect.stringContaining(join(root, AMBIENT_TSCONFIG))]);
    },
    SPAWN_TIMEOUT_MS,
  );
});
