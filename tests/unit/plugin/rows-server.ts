/**
 * A dev server over modules that loop over one another's rows, for the tests of how the plugin
 * keeps served modules in step with the files they were compiled from.
 */

import { readFileSync, rmSync } from "node:fs";

import { Checker } from "typescript/async";
import { normalizePath, type Plugin, type ServerOptions, type ViteDevServer } from "vite";
import { expect, onTestFinished, vi } from "vitest";

import type { EcstaticOptions } from "../../../src/plugin/options.js";
import ecstatic from "../../../src/plugin/vite.js";
import { mainProject } from "../optimizer/main-project.js";
import { projectPath } from "../optimizer/project.js";
import { createProject, writeFixture } from "./tsconfig-fixtures.js";
import { startServer, viteId } from "./vite-host.js";

// ---------------------------------------------------------------------------
// Fixture modules
// ---------------------------------------------------------------------------

type EnvironmentName = "client" | "ssr";

export const ENVIRONMENTS: readonly EnvironmentName[] = ["client", "ssr"];

/** Two modules that each loop over the rows of the other, named only as a type. */
export const LEFT_FILE = "app/left.ts";
export const RIGHT_FILE = "app/right.ts";

/** A module declaring the same rows as {@link RIGHT_FILE}. */
export const SPARE_FILE = "app/spare.ts";

/**
 * A module that loops over the rows of {@link RIGHT_FILE} and that no module reads, so Vite, which
 * links a module to the files its rewrite read, reloads the page for it.
 */
export const READER_FILE = "app/reader.ts";

/** The field the edits below add; the rewrite of a loop over the rows names every field. */
export const ADDED_FIELD = "banana";

/** The main project's components with a field added to `Position`, which every shape key of it names. */
export const EDITED_COMPONENTS = `import { component } from "../src/ecstatic/index.js";

export const Position = component("Position", { x: 0, y: 0, ${ADDED_FIELD}: 0 });
export const Velocity = component("Velocity", { dx: 0, dy: 0 });
`;

export const FULL_RELOAD = expect.objectContaining({ type: "full-reload" });

/** What a module of rows varies by. */
interface RowsOptions {
  /** The fields of the module's own rows. */
  readonly fields?: string;
  /** The file, beside the module, that declares the rows it loops over. */
  readonly from?: string;
  /** Whether the module also holds a call the optimizer bails on. */
  readonly bails?: boolean;
}

/** A module that declares the rows of `own` and loops over the rows of `other`. */
export function rowsSource(own: string, other: string, options: RowsOptions = {}): string {
  const { fields = "x: 0", from = other.toLowerCase(), bails = false } = options;
  const bailing = bails ? `each(rows, async (e) => {\n    e.${other}.x += 1;\n});\n` : "";
  return `import { archetype, component, each, type Storage } from "../src/ecstatic/index.js";
import type { ${other}Row } from "./${from}.js";

export const ${own} = component("${own}", { ${fields} });
export const ${own}Row = archetype([${own}]);
declare const rows: Storage<typeof ${other}Row>;

each(rows, (e) => {
    e.${other}.x += 1;
});
${bailing}`;
}

export const LEFT_SOURCE = rowsSource("Left", "Right");
export const RIGHT_SOURCE = rowsSource("Right", "Left");
export const EDITED_FIELDS = { fields: `x: 0, ${ADDED_FIELD}: 0` };
export const EDITED_RIGHT_SOURCE = rowsSource("Right", "Left", EDITED_FIELDS);

// ---------------------------------------------------------------------------
// Gates
// ---------------------------------------------------------------------------

/** A step held on its way. */
interface Held {
  /** Settles once the step is held. */
  readonly reached: Promise<void>;
  release(): void;
}

/** A {@link Held} step as the step itself sees it. */
interface Gate extends Held {
  /** Marks the step held, and settles once it may go on. */
  pass(): Promise<void>;
}

/** Makes a gate that opens at the latest when the running test finishes. */
function makeGate(): Gate {
  const reached = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  onTestFinished(() => {
    released.resolve();
  });
  return {
    reached: reached.promise,
    release: released.resolve,
    pass: async () => {
      reached.resolve();
      await released.promise;
    },
  };
}

// ---------------------------------------------------------------------------
// Rows server
// ---------------------------------------------------------------------------

/** A dev server over the modules of rows, with file events sent by hand. */
export interface RowsServer {
  readonly server: ViteDevServer;
  /** The code served for the module `rel` in `environment`. */
  serve(environment: EnvironmentName, rel: string): Promise<string | undefined>;
  /** Makes a plugin ahead of the optimizer hand over `text` for `rel` from its next request on. */
  hand(environment: EnvironmentName, rel: string, text: string): void;
  /** Holds the next load of `rel` in `environment` once it has read the disk's text. */
  holdLoad(environment: EnvironmentName, rel: string): Held;
  /** How many modules were loaded since the server started. */
  loads(): number;
  /** Writes `text` to `rel` with no file event. */
  write(rel: string, text: string): void;
  /** Writes `text` to `rel` and returns once Vite has invalidated the modules it changes. */
  edit(rel: string, text: string): Promise<void>;
  /** Deletes `rel` and returns once the plugins have handled its deletion. */
  remove(rel: string): Promise<void>;
  /** Writes `text` to the new file `rel` and reports it created. */
  create(rel: string, text: string): void;
}

/** The key of a module's handed text and held load in one environment. */
function loadKey(environment: string, id: string): string {
  return `${environment} ${id}`;
}

/**
 * Starts a dev server for the running test, whose watcher reports only the edits the test makes.
 *
 * @param serverOptions - Server options over the defaults.
 * @param options - The optimizer's options.
 * @param files - Files added to the project by path, each replacing a default one of the same path.
 * @returns The started server, which no module was requested from yet.
 */
export async function startRowsServer(
  serverOptions: ServerOptions = {},
  options: EcstaticOptions = {},
  files: Readonly<Record<string, string>> = {},
): Promise<RowsServer> {
  const root = createProject(
    mainProject({
      [LEFT_FILE]: LEFT_SOURCE,
      [RIGHT_FILE]: RIGHT_SOURCE,
      [SPARE_FILE]: RIGHT_SOURCE,
      [READER_FILE]: rowsSource("Reader", "Right"),
      ...files,
    }),
  );
  const handed = new Map<string, string>();
  const gates = new Map<string, Gate>();
  let loads = 0;
  const handing: Plugin = {
    name: "handing",
    enforce: "pre",
    async load(id) {
      loads += 1;
      const key = loadKey(this.environment.name, id);
      const gate = gates.get(key);
      if (gate === undefined) return handed.get(key);
      gates.delete(key);
      const text = readFileSync(id, "utf8");
      await gate.pass();
      return text;
    },
  };
  const server = await startServer(root, [handing, ecstatic(options)], {
    watch: null,
    // Transforms only the modules a test requests.
    preTransformRequests: false,
    ...serverOptions,
  });
  onTestFinished(() => server.close());
  return {
    server,
    serve: async (environment, rel) => {
      const result = await server.environments[environment].transformRequest(`/${rel}`);
      return result?.code;
    },
    hand: (environment, rel, text) => {
      const id = viteId(root, rel);
      handed.set(loadKey(environment, id), text);
      // Invalidating the module through the graph would invalidate its dependents with it.
      const node = server.environments[environment].moduleGraph.getModuleById(id);
      if (node !== undefined) node.transformResult = null;
    },
    holdLoad: (environment, rel) => {
      const gate = makeGate();
      gates.set(loadKey(environment, viteId(root, rel)), gate);
      return gate;
    },
    loads: () => loads,
    write: (rel, text) => {
      writeFixture(projectPath(root, rel), text);
    },
    edit: async (rel, text) => {
      writeFixture(projectPath(root, rel), text);
      const { moduleGraph } = server.environments.ssr;
      // Vite calls it once the plugins' `watchChange` hooks are done.
      const invalidated = vi.spyOn(moduleGraph, "onFileChange");
      server.watcher.emit("change", projectPath(root, rel));
      await vi.waitFor(() => {
        expect(invalidated).toHaveBeenCalledWith(viteId(root, rel));
      });
      invalidated.mockRestore();
    },
    remove: async (rel) => {
      rmSync(projectPath(root, rel));
      const { moduleGraph } = server.environments.ssr;
      // Vite calls it once the plugins' `watchChange` hooks are done.
      const deleted = vi.spyOn(moduleGraph, "onFileDelete");
      server.watcher.emit("unlink", projectPath(root, rel));
      await vi.waitFor(() => {
        expect(deleted).toHaveBeenCalledWith(viteId(root, rel));
      });
      deleted.mockRestore();
    },
    create: (rel, text) => {
      writeFixture(projectPath(root, rel), text);
      server.watcher.emit("add", projectPath(root, rel));
    },
  };
}

// ---------------------------------------------------------------------------
// Races and requests
// ---------------------------------------------------------------------------

/** A plugin that holds the first load of one module, and the moment it read the module. */
interface StaleLoad {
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
export function staleFirstLoad(rel: string): StaleLoad {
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

/** Requests both modules of rows in every environment, one after the other. */
export async function serveAll(rows: RowsServer): Promise<void> {
  for (const environment of ENVIRONMENTS) {
    await rows.serve(environment, RIGHT_FILE);
    await rows.serve(environment, LEFT_FILE);
  }
}

/** How many modules a request of {@link READER_FILE} loads after an edit of a file it never reads. */
export async function loadsAfterUnrelatedEdit(rows: RowsServer): Promise<number> {
  const before = rows.loads();
  await rows.edit(SPARE_FILE, `${RIGHT_SOURCE}// edited\n`);
  await rows.serve("client", READER_FILE);
  return rows.loads() - before;
}

/** Holds the next rewrite at its first question to the type checker; later ones go through. */
export function holdNextRewrite(): Held {
  const gate = makeGate();
  const asking = vi
    .spyOn(Checker.prototype, "getSymbolAtLocation")
    .mockImplementationOnce(async function held(this: Checker, node) {
      await gate.pass();
      return await this.getSymbolAtLocation(node);
    });
  onTestFinished(() => {
    asking.mockRestore();
  });
  return gate;
}
