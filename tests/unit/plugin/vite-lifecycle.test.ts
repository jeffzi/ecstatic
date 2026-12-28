import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { Checker, Program } from "typescript/async";
import {
  build,
  createServer,
  type InlineConfig,
  normalizePath,
  type Plugin,
  type PluginOption,
  type ServerOptions,
  type ViteDevServer,
} from "vite";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";

import ecstatic from "../../../src/plugin/vite.js";
import {
  ASYNC_CALL,
  callPosition,
  COMPONENTS_FILE,
  HEALTH_FILE,
  MAIN_FILE,
  MAIN_SOURCE,
  mainProject,
  STATUES_CALL,
} from "../optimizer/main-project.js";
import { processesStartedSince, runningProcesses, waitUntilDead } from "../optimizer/processes.js";
import { projectPath, SPAWN_TIMEOUT_MS } from "../optimizer/project.js";
import { createProject, removeTempDirs, writeFixture } from "./tsconfig-fixtures.js";
import { startPlugin, transformCollecting, viteId } from "./vite-host.js";

/** How long a dev server may take to see a change on disk and act on it. */
const REBUILD_TIMEOUT_MS = 15_000;

/**
 * How long one build of a watch build may take. A rebuild scans and transforms every module again,
 * so it gets the budget of the first build, which also starts the compiler process.
 */
const WATCH_BUILD_TIMEOUT_MS = SPAWN_TIMEOUT_MS;

/** How long a watch build case may take to set up: two builds and the project around them. */
const WATCH_SETUP_TIMEOUT_MS = 3 * WATCH_BUILD_TIMEOUT_MS;

/** The main project's components with a field added to `Position`, which every shape key of it names. */
const EDITED_COMPONENTS = `import { component } from "../src/ecstatic/index.js";

export const Position = component("Position", { x: 0, y: 0, banana: 0 });
export const Velocity = component("Velocity", { dx: 0, dy: 0 });
`;

/** The field {@link EDITED_COMPONENTS} adds. */
const ADDED_FIELD = "banana";

/** What a mocked listing of the program's files rejects with. */
const LISTING_FAILURE = "listing went bananas";

/** A module that names its archetype only as a type, so the bundle never imports the schema. */
const TYPED_SOURCE = `import { each, type Storage } from "../src/ecstatic/index.js";
import type { Mover } from "./schema.js";

declare const movers: Storage<typeof Mover>;

each(movers, (e) => {
    e.Position.x += 1;
});
`;

const SCHEMA_FILE = "app/schema.ts";

/** The schema {@link TYPED_SOURCE} names, its one component holding `fields`. */
function schemaSource(fields: string): string {
  return `import { archetype, component } from "../src/ecstatic/index.js";

export const Position = component("Position", { ${fields} });
export const Mover = archetype([Position]);
`;
}

/** What a probe saw of a build: the compiler processes running and the code of each module. */
interface Probe {
  readonly plugin: Plugin;
  /**
   * Every compiler child process of this process that was running at a build's first module load
   * or as it generated its bundle, apart from those running before.
   */
  readonly processes: Set<number>;
  /** The latest code of each module id, as the plugins before the probe left it. */
  readonly outputs: Map<string, string>;
  /**
   * How many bundles the build generated, counted once each bundle's processes are recorded, so a
   * wait on it sees them.
   */
  bundles: number;
  /** The message of each build error a watch build's watcher reported. */
  readonly errors: string[];
  /** Each event a watch build's watcher reported, with the milliseconds since it started. */
  readonly events: string[];
  /** Whether a watch build's watcher has a rebuild running or a change it has yet to rebuild. */
  rebuilding: boolean;
}

/**
 * A plugin that records the compiler processes started since `before`, at each build's first
 * module load and as it generates its bundle, and the code each transform hands it. Placed after
 * `ecstatic()`, it sees the plugin's output.
 *
 * It lists processes twice per build rather than at every load: a listing starts a process, which
 * on Windows takes long enough that one per load stretches a rebuild, and so a watcher's close,
 * which waits for the rebuild's loads, past a test's timeout.
 *
 * @param before - The compiler processes running before the build.
 * @returns The probe, whose fields fill in as the build runs.
 */
function processProbe(before: ReadonlySet<number>): Probe {
  let snapshots = Promise.resolve();
  let sampled = false;
  const sample = async (): Promise<void> => {
    const previous = snapshots;
    snapshots = (async () => {
      await previous;
      for (const pid of await processesStartedSince(before)) probe.processes.add(pid);
    })();
    await snapshots;
  };
  const probe: Probe = {
    processes: new Set(),
    outputs: new Map(),
    bundles: 0,
    errors: [],
    events: [],
    rebuilding: false,
    plugin: {
      name: "process-probe",
      enforce: "pre",
      buildStart() {
        sampled = false;
      },
      async load() {
        if (sampled) return null;
        sampled = true;
        await sample();
        return null;
      },
      transform(code, id) {
        probe.outputs.set(id, code);
        return null;
      },
      async generateBundle() {
        await sample();
        probe.bundles += 1;
      },
    },
  };
  return probe;
}

/** A plugin that holds the first load of one module, and the moment it read the module. */
interface StaleLoad {
  /** The plugin over the project at `root`. */
  plugin(root: string): Plugin;
  /** Settles once the held load has read the module. */
  readonly read: Promise<void>;
}

/**
 * A plugin whose first load of a module hands Vite text older than the disk's, as a load racing a
 * change does. Later loads read the disk as Vite does.
 *
 * @param rel - The module, which the first load reads, then holds until the watcher reports it
 *   changed.
 * @returns The plugin, and the moment the held load read the module.
 */
function staleFirstLoad(rel: string): StaleLoad {
  const read = Promise.withResolvers<void>();
  const reported = Promise.withResolvers<void>();
  let held = false;
  return {
    read: read.promise,
    plugin: (root) => {
      const file = projectPath(root, rel);
      return {
        name: "stale-first-load",
        enforce: "pre",
        async load(id) {
          if (held || normalizePath(id) !== normalizePath(file)) return null;
          held = true;
          const text = readFileSync(file, "utf8");
          read.resolve();
          await reported.promise;
          return text;
        },
        watchChange(id) {
          if (normalizePath(id) === normalizePath(file)) reported.resolve();
        },
      };
    },
  };
}

/** A Vite build of the main project at `root`, from `app/main.ts`, through `plugins`. */
function buildConfig(root: string, plugins: PluginOption[]): InlineConfig {
  return {
    root,
    configFile: false,
    logLevel: "silent",
    plugins,
    build: {
      outDir: join(root, "dist"),
      emptyOutDir: true,
      minify: false,
      rolldownOptions: { input: projectPath(root, MAIN_FILE), external: [/^ecstatic\//u] },
    },
  };
}

/**
 * Starts a watch build of the main project through the optimizer and a probe.
 *
 * @param root - The project's directory.
 * @param probe - Records each build error the watcher reports and whether it is rebuilding.
 * @returns The watcher, whose `close` ends the build.
 */
async function startWatchBuild(root: string, probe: Probe): Promise<{ close(): Promise<void> }> {
  const config = buildConfig(root, [ecstatic(), probe.plugin]);
  const output = await build({ ...config, build: { ...config.build, watch: {} } });
  if (!("close" in output)) throw new Error("the watch build returned no watcher");
  const started = Date.now();
  probe.rebuilding = true;
  output.on("event", (event) => {
    probe.events.push(`${event.code} at ${Date.now() - started} ms`);
    if (event.code === "ERROR") probe.errors.push(event.error.message);
    if (event.code === "START") probe.rebuilding = true;
    if (event.code === "END" || event.code === "ERROR") probe.rebuilding = false;
  });
  output.on("change", (id) => {
    probe.events.push(`change of ${id} at ${Date.now() - started} ms`);
    probe.rebuilding = true;
  });
  return output;
}

/** Waits until the watch build behind `probe` generated `count` bundles, naming every watcher event seen when it did not. */
async function waitForBundles(probe: Probe, count: number): Promise<void> {
  try {
    await vi.waitFor(
      () => {
        expect(probe.errors).toStrictEqual([]);
        expect(probe.bundles).toBeGreaterThanOrEqual(count);
      },
      { timeout: WATCH_BUILD_TIMEOUT_MS },
    );
  } catch (error) {
    const seen = probe.events.join("; ");
    throw new Error(
      `the watch build generated ${probe.bundles} of ${count} bundles; events: ${seen}`,
      {
        cause: error,
      },
    );
  }
}

/** Waits until the watch build behind `probe` has no rebuild running or pending, so a close does not wait on one. */
async function waitUntilIdle(probe: Probe): Promise<void> {
  await vi.waitFor(
    () => {
      expect(probe.rebuilding).toBe(false);
    },
    { timeout: WATCH_BUILD_TIMEOUT_MS },
  );
}

async function waitUntilAllDead(processes: Iterable<number>): Promise<void> {
  await Promise.all([...processes].map(waitUntilDead));
}

/** A fresh import of the plugin, after the mocks a case registered; the mocks go when the case ends. */
async function freshEcstatic(): Promise<typeof ecstatic> {
  vi.resetModules();
  onTestFinished(() => {
    vi.doUnmock("typescript/async");
    vi.resetModules();
  });
  const fresh = await import("../../../src/plugin/vite.js");
  return fresh.default;
}

/** An error as Node's module loader raises it, with its `code`. */
function loaderError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

let root: string;

beforeAll(() => {
  root = createProject(mainProject());
});

afterAll(() => {
  removeTempDirs();
});

describe("ecstatic() for Vite", () => {
  describe("when a build finishes", () => {
    let probe: Probe;

    beforeAll(async () => {
      probe = processProbe(await runningProcesses());
      await build(buildConfig(root, [ecstatic(), probe.plugin]));
    }, SPAWN_TIMEOUT_MS);

    it("keeps one compiler process for the whole build", () => {
      expect(probe.processes.size).toBe(1);
    });

    it("ends the compiler process", async () => {
      await expect(waitUntilAllDead(probe.processes)).resolves.toBeUndefined();
    });
  });

  it(
    "ends the compiler process when the build fails",
    async () => {
      const probe = processProbe(await runningProcesses());

      const building = build(buildConfig(root, [ecstatic({ strict: true }), probe.plugin]));

      const { line, column } = callPosition(root, ASYNC_CALL);
      await expect(building).rejects.toThrow(
        `${viteId(root, MAIN_FILE)}:${line}:${column}: ecstatic: `,
      );
      expect(probe.processes.size).toBe(1);
      await expect(waitUntilAllDead(probe.processes)).resolves.toBeUndefined();
    },
    SPAWN_TIMEOUT_MS,
  );

  describe("in a watch build", () => {
    let watchRoot: string;
    let probe: Probe;
    let watcher: { close(): Promise<void> } | undefined;

    beforeAll(async () => {
      watchRoot = createProject(mainProject());
      probe = processProbe(await runningProcesses());
      watcher = await startWatchBuild(watchRoot, probe);
      await waitForBundles(probe, 1);
      writeFixture(projectPath(watchRoot, COMPONENTS_FILE), EDITED_COMPONENTS);
      await waitForBundles(probe, 2);
    }, WATCH_SETUP_TIMEOUT_MS);

    afterAll(async () => {
      await watcher?.close();
    });

    it("re-transforms a module after a declaration file its rewrite consulted changes", () => {
      const output = probe.outputs.get(viteId(watchRoot, MAIN_FILE));

      expect(output).toContain(ADDED_FIELD);
    });

    it("keeps one compiler process across rebuilds", () => {
      expect(probe.processes.size).toBe(1);
    });

    it("ends the compiler process when the watcher closes", async () => {
      await waitUntilIdle(probe);
      const closing = watcher?.close();
      watcher = undefined;
      await closing;

      await expect(waitUntilAllDead(probe.processes)).resolves.toBeUndefined();
    });
  });

  describe("in a watch build whose module names its schema only as a type", () => {
    let watchRoot: string;
    let probe: Probe;
    let watcher: { close(): Promise<void> } | undefined;

    beforeAll(async () => {
      watchRoot = createProject(
        mainProject({ [MAIN_FILE]: TYPED_SOURCE, [SCHEMA_FILE]: schemaSource("x: 0") }),
      );
      probe = processProbe(await runningProcesses());
      watcher = await startWatchBuild(watchRoot, probe);
      await waitForBundles(probe, 1);
      writeFixture(projectPath(watchRoot, SCHEMA_FILE), schemaSource(`x: 0, ${ADDED_FIELD}: 0`));
      await waitForBundles(probe, 2);
    }, WATCH_SETUP_TIMEOUT_MS);

    afterAll(async () => {
      await watcher?.close();
    });

    it("re-transforms the module after the schema its rewrite consulted changes", () => {
      const output = probe.outputs.get(viteId(watchRoot, MAIN_FILE));

      expect(output).toContain(ADDED_FIELD);
    });
  });

  describe("in a dev server", () => {
    /** A dev server over a new project, with the compiler processes serving its main module started. */
    interface DevServer {
      readonly root: string;
      readonly server: ViteDevServer;
      readonly processes: readonly number[];
    }

    /** The code `server` serves for the main module in `environment`. */
    async function servedMain(
      server: ViteDevServer,
      environment: "client" | "ssr" = "client",
    ): Promise<string | undefined> {
      const result = await server.environments[environment].transformRequest(`/${MAIN_FILE}`);
      return result?.code;
    }

    /**
     * Starts a dev server over a new project and serves its main module once.
     *
     * @param plugins - Makes the plugins ahead of the optimizer from the project's root.
     * @param serverOptions - Server options over the defaults.
     * @returns The server, its root, and the compiler processes it started.
     */
    async function startDevServer(
      plugins: (root: string) => PluginOption[] = () => [],
      serverOptions: ServerOptions = {},
    ): Promise<DevServer> {
      const devRoot = createProject(mainProject());
      const before = await runningProcesses();
      const server = await createServer({
        root: devRoot,
        configFile: false,
        logLevel: "silent",
        appType: "custom",
        resolve: {
          alias: { "ecstatic/internal": projectPath(devRoot, "src/ecstatic/internal.ts") },
        },
        server: { middlewareMode: true, ws: false, ...serverOptions },
        plugins: [...plugins(devRoot), ecstatic()],
      });
      await servedMain(server);
      const processes = await processesStartedSince(before);
      return { root: devRoot, server, processes };
    }

    it(
      "serves a module rewritten again after a declaration file its rewrite consulted changes",
      async () => {
        const { root: devRoot, server } = await startDevServer();
        onTestFinished(() => server.close());

        writeFixture(projectPath(devRoot, COMPONENTS_FILE), EDITED_COMPONENTS);

        await expect(
          vi.waitFor(
            async () => {
              expect(await servedMain(server)).toContain(ADDED_FIELD);
            },
            { timeout: REBUILD_TIMEOUT_MS },
          ),
        ).resolves.toBeUndefined();
      },
      SPAWN_TIMEOUT_MS,
    );

    it(
      "reloads the page after a module its rewrite consulted changes, even one that accepts its own updates",
      async () => {
        const { root: devRoot, server } = await startDevServer((dir) => {
          const file = projectPath(dir, COMPONENTS_FILE);
          writeFixture(file, `${readFileSync(file, "utf8")}import.meta.hot?.accept();\n`);
          return [];
        });
        onTestFinished(() => server.close());
        const { client } = server.environments;
        await client.transformRequest(`/${COMPONENTS_FILE}`);
        const send = vi.spyOn(client.hot, "send");

        writeFixture(
          projectPath(devRoot, COMPONENTS_FILE),
          `${EDITED_COMPONENTS}import.meta.hot?.accept();\n`,
        );

        await expect(
          vi.waitFor(
            () => {
              expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: "full-reload" }));
            },
            { timeout: REBUILD_TIMEOUT_MS },
          ),
        ).resolves.toBeUndefined();
      },
      SPAWN_TIMEOUT_MS,
    );

    it(
      "serves a module rewritten again after a module it imports and its rewrite consulted changes, with HMR off",
      async () => {
        const { root: devRoot, server } = await startDevServer(undefined, { hmr: false });
        onTestFinished(() => server.close());
        await servedMain(server, "ssr");

        writeFixture(projectPath(devRoot, COMPONENTS_FILE), EDITED_COMPONENTS);

        await expect(
          vi.waitFor(
            async () => {
              expect(await servedMain(server, "ssr")).toContain(ADDED_FIELD);
            },
            { timeout: REBUILD_TIMEOUT_MS },
          ),
        ).resolves.toBeUndefined();
      },
      SPAWN_TIMEOUT_MS,
    );

    it(
      "serves a module rewritten again after a module its rewrite consulted is transformed from newer text",
      async () => {
        const stale = staleFirstLoad(COMPONENTS_FILE);
        const { root: devRoot, server } = await startDevServer((dir) => [stale.plugin(dir)]);
        onTestFinished(() => server.close());
        await stale.read;

        writeFixture(projectPath(devRoot, COMPONENTS_FILE), EDITED_COMPONENTS);

        await expect(
          vi.waitFor(
            async () => {
              expect(await servedMain(server)).toContain(ADDED_FIELD);
            },
            { timeout: REBUILD_TIMEOUT_MS },
          ),
        ).resolves.toBeUndefined();
      },
      SPAWN_TIMEOUT_MS,
    );

    it(
      "ends the compiler process when the server closes",
      async () => {
        const { server, processes } = await startDevServer();

        await server.close();

        expect(processes).toHaveLength(1);
        await expect(waitUntilAllDead(processes)).resolves.toBeUndefined();
      },
      SPAWN_TIMEOUT_MS,
    );
  });

  it(
    "keeps rewriting through one instance after another over the same project closed",
    async () => {
      const closing = await startPlugin(root, ecstatic());
      onTestFinished(() => closing.close());
      const remaining = await startPlugin(root, ecstatic());
      onTestFinished(() => remaining.close());

      await closing.close();
      const result = await remaining.transform(MAIN_SOURCE, viteId(root, MAIN_FILE));

      expect(result).toStrictEqual(
        expect.objectContaining({ code: expect.not.stringContaining(STATUES_CALL) }),
      );
    },
    SPAWN_TIMEOUT_MS,
  );

  it(
    "fails the module being transformed, naming the exit, when the compiler process died before it",
    async () => {
      const before = await runningProcesses();
      const host = await startPlugin(root, ecstatic());
      onTestFinished(() => host.close());
      const started = await processesStartedSince(before);
      for (const pid of started) process.kill(pid, "SIGKILL");
      await waitUntilAllDead(started);

      const transforming = host.transform(MAIN_SOURCE, viteId(root, MAIN_FILE));

      await expect(transforming).rejects.toThrow(/exited/u);
    },
    SPAWN_TIMEOUT_MS,
  );

  describe.each([
    { history: "had transformed", transformed: true },
    { history: "never transformed", transformed: false },
  ])("when the disk deletes a file it $history", ({ transformed }) => {
    /**
     * Transforms the main file once a file it needs was deleted.
     *
     * @param options - Whether that file is back on disk before the transform.
     * @returns What the transform of the main file returned.
     */
    async function transformAfterDelete({ recreated }: { readonly recreated: boolean }) {
      const changedRoot = createProject(mainProject());
      const host = await startPlugin(changedRoot, ecstatic());
      onTestFinished(() => host.close());
      const health = projectPath(changedRoot, HEALTH_FILE);
      const healthText = readFileSync(health, "utf8");
      if (transformed) await host.transform(healthText, viteId(changedRoot, HEALTH_FILE));
      rmSync(health);
      await host.watchChange(viteId(changedRoot, HEALTH_FILE), "delete");
      if (recreated) {
        await host.transform(MAIN_SOURCE, viteId(changedRoot, MAIN_FILE));
        writeFixture(health, healthText);
        await host.watchChange(viteId(changedRoot, HEALTH_FILE), "create");
      }
      return await host.transform(MAIN_SOURCE, viteId(changedRoot, MAIN_FILE));
    }

    it(
      "keeps the call needing it",
      async () => {
        const result = await transformAfterDelete({ recreated: false });

        expect(result).toStrictEqual(
          expect.objectContaining({ code: expect.stringContaining(STATUES_CALL) }),
        );
      },
      SPAWN_TIMEOUT_MS,
    );

    it(
      "rewrites the call again once the disk re-creates it",
      async () => {
        const result = await transformAfterDelete({ recreated: true });

        expect(result).toStrictEqual(
          expect.objectContaining({ code: expect.not.stringContaining(STATUES_CALL) }),
        );
      },
      SPAWN_TIMEOUT_MS,
    );
  });

  it(
    "warns of a file it could not analyze at the file's start",
    async () => {
      const reading = vi
        .spyOn(Checker.prototype, "getSymbolAtLocation")
        .mockRejectedValue(new Error("banana split"));
      onTestFinished(() => {
        reading.mockRestore();
      });
      const host = await startPlugin(root, ecstatic());
      onTestFinished(() => host.close());

      const { logs } = await transformCollecting(host, MAIN_SOURCE, viteId(root, MAIN_FILE));

      expect(logs).toStrictEqual([
        expect.objectContaining({
          message: expect.stringContaining("banana split"),
          loc: { file: viteId(root, MAIN_FILE), line: 1, column: 0 },
        }),
      ]);
    },
    SPAWN_TIMEOUT_MS,
  );

  describe("when the build starts", () => {
    it.each([
      {
        name: "typescript is missing",
        error: loaderError(
          "ERR_MODULE_NOT_FOUND",
          "Cannot find package 'typescript' imported from /app/node_modules/ecstatic/dist/plugin/optimizer/compiler.js",
        ),
        cause: /`typescript` package.*not installed/u,
      },
      {
        name: "typescript has no typescript/async export",
        error: loaderError(
          "ERR_PACKAGE_PATH_NOT_EXPORTED",
          `Package subpath './async' is not defined by "exports" in /app/node_modules/typescript/package.json`,
        ),
        cause: /no `typescript\/async` export.*7\.1 or later/u,
      },
    ])("fails naming the cause when $name", async ({ error, cause }) => {
      vi.doMock("typescript/async", () => {
        throw error;
      });
      const plugin = await freshEcstatic();

      const starting = startPlugin(root, plugin());

      await expect(starting).rejects.toThrow(cause);
    });

    it(
      "closes the session it opened when listing the program's files fails",
      async () => {
        const before = await runningProcesses();
        const started: number[] = [];
        const listing = vi
          .spyOn(Program.prototype, "getSourceFileNames")
          .mockImplementation(async () => {
            started.push(...(await processesStartedSince(before)));
            throw new Error(LISTING_FAILURE);
          });
        onTestFinished(() => {
          listing.mockRestore();
        });

        const starting = startPlugin(root, ecstatic());

        await expect(starting).rejects.toThrow(LISTING_FAILURE);
        expect(started).toHaveLength(1);
        await expect(waitUntilAllDead(started)).resolves.toBeUndefined();
      },
      SPAWN_TIMEOUT_MS,
    );
  });
});
