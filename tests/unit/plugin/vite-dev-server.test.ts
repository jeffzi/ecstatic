import { readFileSync, rmSync } from "node:fs";

import { Checker } from "typescript/async";
import {
  normalizePath,
  type Plugin,
  type PluginOption,
  type ServerOptions,
  type ViteDevServer,
} from "vite";
import { afterAll, describe, expect, it, onTestFinished, vi } from "vitest";

import type { EcstaticOptions } from "../../../src/plugin/options.js";
import ecstatic from "../../../src/plugin/vite.js";
import { COMPONENTS_FILE, MAIN_FILE, mainProject } from "../optimizer/main-project.js";
import { ROW_LOOP } from "../optimizer/printed.js";
import { processesStartedSince, runningProcesses, waitUntilDead } from "../optimizer/processes.js";
import { projectPath, SPAWN_TIMEOUT_MS } from "../optimizer/project.js";
import { createProject, removeTempDirs, writeFixture } from "./tsconfig-fixtures.js";
import { startServer, viteId } from "./vite-host.js";

type EnvironmentName = "client" | "ssr";

const ENVIRONMENTS: readonly EnvironmentName[] = ["client", "ssr"];

/** Two modules that each loop over the rows of the other, named only as a type. */
const LEFT_FILE = "app/left.ts";
const RIGHT_FILE = "app/right.ts";

/** A module declaring the same rows as {@link RIGHT_FILE}. */
const SPARE_FILE = "app/spare.ts";

/**
 * A module that loops over the rows of {@link RIGHT_FILE} and that no module reads, so Vite, which
 * links a module to the files its rewrite read, reloads the page for it.
 */
const READER_FILE = "app/reader.ts";

/** The field the edits below add; the rewrite of a loop over the rows names every field. */
const ADDED_FIELD = "banana";

/** How long a dev server may take to see a change on disk and act on it. */
const REBUILD_TIMEOUT_MS = 15_000;

/** The main project's components with a field added to `Position`, which every shape key of it names. */
const EDITED_COMPONENTS = `import { component } from "../src/ecstatic/index.js";

export const Position = component("Position", { x: 0, y: 0, ${ADDED_FIELD}: 0 });
export const Velocity = component("Velocity", { dx: 0, dy: 0 });
`;

/** The message that tells an environment's clients to reload. */
const FULL_RELOAD = expect.objectContaining({ type: "full-reload" });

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
function rowsSource(own: string, other: string, options: RowsOptions = {}): string {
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

const LEFT_SOURCE = rowsSource("Left", "Right");
const RIGHT_SOURCE = rowsSource("Right", "Left");
const EDITED_FIELDS = { fields: `x: 0, ${ADDED_FIELD}: 0` };
const EDITED_RIGHT_SOURCE = rowsSource("Right", "Left", EDITED_FIELDS);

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

/** A dev server over the modules of rows, with file events sent by hand. */
interface RowsServer {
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
  /** Writes `text` to `rel` and returns once every environment has handled the file's change. */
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
 * @returns The started server, which no module was requested from yet.
 */
async function startRowsServer(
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

/** Requests both modules of rows in every environment, one after the other. */
async function serveAll(rows: RowsServer): Promise<void> {
  for (const environment of ENVIRONMENTS) {
    await rows.serve(environment, RIGHT_FILE);
    await rows.serve(environment, LEFT_FILE);
  }
}

/** Holds the next rewrite at its first question to the type checker; later ones go through. */
function holdNextRewrite(): Held {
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

afterAll(() => {
  removeTempDirs();
});

describe("ecstatic() for Vite in a dev server", () => {
  describe("when the server restarts with the same plugin", () => {
    it(
      "still rewrites modules",
      async () => {
        const rows = await startRowsServer();

        await rows.server.restart();

        expect(await rows.serve("client", LEFT_FILE)).toContain(ROW_LOOP);
      },
      SPAWN_TIMEOUT_MS,
    );

    it(
      "ends the compiler process once the restarted server closes",
      async () => {
        const before = await runningProcesses();
        const rows = await startRowsServer();
        await serveAll(rows);
        await rows.server.restart();
        await serveAll(rows);
        const started = await processesStartedSince(before);

        await rows.server.close();

        expect(started).toHaveLength(1);
        await expect(Promise.all(started.map(waitUntilDead))).resolves.toBeDefined();
      },
      SPAWN_TIMEOUT_MS,
    );
  });

  describe("when a transform of a module's older text finishes last", () => {
    /** A transform that has read its module's text and waits to go on. */
    interface LateTransform {
      release(): void;
      /** Settles once the transform ends. */
      readonly done: Promise<unknown>;
    }

    /** Starts a client transform of `rel`, held once it has read `text` from the disk. */
    async function startLateTransform(
      rows: RowsServer,
      rel: string,
      text: string,
    ): Promise<LateTransform> {
      // Vite answers a later request with a pending one unless it knows the module's node.
      await rows.serve("client", rel);
      await rows.edit(rel, `${text}// touched\n`);
      const load = rows.holdLoad("client", rel);
      const done = rows.serve("client", rel);
      await load.reached;
      return {
        release: () => {
          load.release();
        },
        done,
      };
    }

    it(
      "serves a dependent compiled from the edited file, though that transform compiles its text again",
      async () => {
        const rows = await startRowsServer();
        const late = await startLateTransform(rows, RIGHT_FILE, RIGHT_SOURCE);
        await rows.edit(RIGHT_FILE, EDITED_RIGHT_SOURCE);
        const rewrite = holdNextRewrite();
        late.release();
        await rewrite.reached;
        await rows.serve("client", RIGHT_FILE);
        await rows.edit(LEFT_FILE, `${LEFT_SOURCE}// edited\n`);

        rewrite.release();
        await late.done;

        expect(await rows.serve("client", READER_FILE)).toContain(ADDED_FIELD);
      },
      SPAWN_TIMEOUT_MS,
    );

    it(
      "serves the module compiled again after an edit of a file only its newer text depends on",
      async () => {
        const rows = await startRowsServer();
        const late = await startLateTransform(rows, READER_FILE, rowsSource("Reader", "Right"));
        await rows.edit(READER_FILE, rowsSource("Reader", "Left"));
        await rows.serve("client", READER_FILE);
        late.release();
        await late.done;

        await rows.edit(LEFT_FILE, rowsSource("Left", "Right", EDITED_FIELDS));

        expect(await rows.serve("client", READER_FILE)).toContain(ADDED_FIELD);
      },
      SPAWN_TIMEOUT_MS,
    );
  });

  describe("when a plugin hands over other text for a file than the disk's", () => {
    it(
      "serves its dependents compiled from the disk's text",
      async () => {
        const rows = await startRowsServer();
        rows.hand("client", RIGHT_FILE, EDITED_RIGHT_SOURCE);
        await rows.serve("client", RIGHT_FILE);

        const served = await rows.serve("client", READER_FILE);

        expect(served).toContain(ROW_LOOP);
        expect(served).not.toContain(ADDED_FIELD);
      },
      SPAWN_TIMEOUT_MS,
    );

    it(
      "tells no client to reload for the dependents it served before",
      async () => {
        const rows = await startRowsServer();
        await rows.serve("client", READER_FILE);
        const send = vi.spyOn(rows.server.environments.client.hot, "send");
        rows.hand("client", RIGHT_FILE, EDITED_RIGHT_SOURCE);

        await rows.serve("client", RIGHT_FILE);

        expect(send).not.toHaveBeenCalledWith(FULL_RELOAD);
      },
      SPAWN_TIMEOUT_MS,
    );
  });

  describe("when a file its dependents were compiled from changes with no file event", () => {
    it(
      "serves them compiled again in every environment once it is first transformed, with HMR off",
      async () => {
        const rows = await startRowsServer({ hmr: false });
        for (const environment of ENVIRONMENTS) await rows.serve(environment, READER_FILE);
        rows.write(RIGHT_FILE, EDITED_RIGHT_SOURCE);

        await rows.serve("client", RIGHT_FILE);

        expect(await rows.serve("client", READER_FILE)).toContain(ADDED_FIELD);
        expect(await rows.serve("ssr", READER_FILE)).toContain(ADDED_FIELD);
      },
      SPAWN_TIMEOUT_MS,
    );

    it(
      "tells the clients of every environment to reload, naming the dependent",
      async () => {
        const rows = await startRowsServer();
        for (const environment of ENVIRONMENTS) await rows.serve(environment, READER_FILE);
        const sends = ENVIRONMENTS.map((name) =>
          vi.spyOn(rows.server.environments[name].hot, "send"),
        );
        rows.write(RIGHT_FILE, EDITED_RIGHT_SOURCE);

        await rows.serve("client", RIGHT_FILE);

        for (const send of sends) {
          expect(send).toHaveBeenCalledWith({
            type: "full-reload",
            path: "*",
            triggeredBy: expect.stringContaining("reader.ts"),
          });
        }
      },
      SPAWN_TIMEOUT_MS,
    );

    describe("when the file and its one dependent read each other", () => {
      /** The messages the client gets as the right module is first transformed after the change. */
      async function messagesAfterChange(
        serverOptions: ServerOptions = {},
        { left = "", right = "" }: { readonly left?: string; readonly right?: string } = {},
      ): Promise<unknown[]> {
        const rows = await startRowsServer(serverOptions);
        await rows.edit(LEFT_FILE, `${LEFT_SOURCE}${left}`);
        await rows.edit(RIGHT_FILE, `${RIGHT_SOURCE}${right}`);
        await rows.serve("client", LEFT_FILE);
        await rows.serve("client", RIGHT_FILE);
        const send = vi.spyOn(rows.server.environments.client.hot, "send");
        const edited = `${EDITED_RIGHT_SOURCE}${right}`;
        rows.write(RIGHT_FILE, edited);
        rows.hand("client", RIGHT_FILE, edited);
        await rows.serve("client", RIGHT_FILE);
        return send.mock.calls.map(([message]) => message);
      }

      it(
        "tells the client to reload",
        async () => {
          const messages = await messagesAfterChange();

          expect(messages).toStrictEqual([FULL_RELOAD]);
        },
        SPAWN_TIMEOUT_MS,
      );

      it.each([
        { accepting: "the dependent accepts it", left: "import.meta.hot?.accept();\n" },
        {
          accepting: "the file accepts it for the dependent",
          right: 'import.meta.hot?.accept("./left.js", () => {});\n',
        },
      ])(
        "sends the client the update alone when $accepting",
        async ({ left = "", right = "" }) => {
          const messages = await messagesAfterChange({}, { left, right });

          expect(messages).toStrictEqual([expect.objectContaining({ type: "update" })]);
        },
        SPAWN_TIMEOUT_MS,
      );

      it(
        "tells the client nothing with HMR off",
        async () => {
          const messages = await messagesAfterChange({ hmr: false });

          expect(messages).toStrictEqual([]);
        },
        SPAWN_TIMEOUT_MS,
      );
    });

    it(
      "serves them compiled again though the file's bails fail its transform",
      async () => {
        const rows = await startRowsServer({}, { strict: true });
        await rows.serve("client", READER_FILE);
        rows.write(RIGHT_FILE, rowsSource("Right", "Left", { ...EDITED_FIELDS, bails: true }));

        await expect(rows.serve("client", RIGHT_FILE)).rejects.toThrow("app/right.ts:");

        expect(await rows.serve("client", READER_FILE)).toContain(ADDED_FIELD);
      },
      SPAWN_TIMEOUT_MS,
    );
  });

  it(
    "serves a module's copy in another environment again once its file, changed with no file event, is first transformed",
    async () => {
      const rows = await startRowsServer();
      await rows.serve("ssr", RIGHT_FILE);
      rows.write(RIGHT_FILE, EDITED_RIGHT_SOURCE);
      await rows.serve("client", RIGHT_FILE);

      const served = await rows.serve("ssr", RIGHT_FILE);

      expect(served).toContain(ADDED_FIELD);
    },
    SPAWN_TIMEOUT_MS,
  );

  it(
    "tells the client to reload once for a reported edit, not again as the new text is transformed",
    async () => {
      const rows = await startRowsServer();
      await rows.serve("client", READER_FILE);
      const send = vi.spyOn(rows.server.environments.client.hot, "send");
      await rows.edit(RIGHT_FILE, EDITED_RIGHT_SOURCE);
      await vi.waitFor(() => {
        expect(send).toHaveBeenCalledWith(FULL_RELOAD);
      });
      send.mockClear();

      await rows.serve("client", RIGHT_FILE);

      expect(send).not.toHaveBeenCalledWith(FULL_RELOAD);
    },
    SPAWN_TIMEOUT_MS,
  );

  it(
    "tells no client to reload for the module whose text shows a change no file event reported",
    async () => {
      const rows = await startRowsServer();
      await rows.serve("client", RIGHT_FILE);
      const send = vi.spyOn(rows.server.environments.client.hot, "send");
      rows.write(RIGHT_FILE, EDITED_RIGHT_SOURCE);
      rows.hand("client", RIGHT_FILE, EDITED_RIGHT_SOURCE);

      await rows.serve("client", RIGHT_FILE);

      expect(send).not.toHaveBeenCalledWith(FULL_RELOAD);
    },
    SPAWN_TIMEOUT_MS,
  );

  it(
    "tells the client only to reload for a reported edit that one reader accepts and two that read each other do not",
    async () => {
      const readsSpare = `import type { RightRow as SpareRow } from "./spare.js";
declare const spares: Storage<typeof SpareRow>;
each(spares, (e) => {
    e.Right.x += 1;
});
`;
      const accepting = `${rowsSource("Reader", "Right", { from: "spare" })}import.meta.hot?.accept();\n`;
      const files = { [LEFT_FILE]: `${LEFT_SOURCE}${readsSpare}`, [READER_FILE]: accepting };
      const rows = await startRowsServer({}, {}, files);
      for (const file of [LEFT_FILE, RIGHT_FILE, READER_FILE]) await rows.serve("client", file);
      const send = vi.spyOn(rows.server.environments.client.hot, "send");

      await rows.edit(SPARE_FILE, EDITED_RIGHT_SOURCE);
      await vi.waitFor(() => {
        expect(send).toHaveBeenCalled();
      });

      expect(send.mock.calls).toStrictEqual([[FULL_RELOAD]]);
    },
    SPAWN_TIMEOUT_MS,
  );

  it(
    "sends the client the update alone for a reported edit when the only reader, which it reads back, accepts it",
    async () => {
      const files = { [LEFT_FILE]: `${LEFT_SOURCE}import.meta.hot?.accept();\n` };
      const rows = await startRowsServer({}, {}, files);
      await rows.serve("client", LEFT_FILE);
      await rows.serve("client", RIGHT_FILE);
      const send = vi.spyOn(rows.server.environments.client.hot, "send");

      await rows.edit(RIGHT_FILE, EDITED_RIGHT_SOURCE);
      await vi.waitFor(() => {
        expect(send).toHaveBeenCalled();
      });

      expect(send.mock.calls).toStrictEqual([[expect.objectContaining({ type: "update" })]]);
    },
    SPAWN_TIMEOUT_MS,
  );

  describe("when a module is first compiled while a file it names cannot be read", () => {
    it(
      "serves the module compiled again once the file is created, its directory with it",
      async () => {
        const files = {
          [READER_FILE]: rowsSource("Reader", "Right", { from: "rows/right" }),
          [RIGHT_FILE]: EDITED_RIGHT_SOURCE,
        };
        const rows = await startRowsServer({}, {}, files);
        await rows.serve("client", READER_FILE);

        rows.create("app/rows/right.ts", 'export type { RightRow } from "../right.js";\n');

        await expect(
          vi.waitFor(async () => {
            expect(await rows.serve("client", READER_FILE)).toContain(ADDED_FIELD);
          }),
        ).resolves.toBeUndefined();
      },
      SPAWN_TIMEOUT_MS,
    );

    it(
      "serves the module compiled again once a later change finds the file readable",
      async () => {
        const rows = await startRowsServer();
        await rows.remove(RIGHT_FILE);
        await rows.serve("client", READER_FILE);

        await rows.edit(RIGHT_FILE, EDITED_RIGHT_SOURCE);

        expect(await rows.serve("client", READER_FILE)).toContain(ADDED_FIELD);
      },
      SPAWN_TIMEOUT_MS,
    );

    it(
      "serves the module compiled again once the file, back with no file event, is first transformed",
      async () => {
        const rows = await startRowsServer();
        await rows.remove(RIGHT_FILE);
        await rows.serve("client", READER_FILE);
        rows.write(RIGHT_FILE, EDITED_RIGHT_SOURCE);

        await rows.serve("client", RIGHT_FILE);

        expect(await rows.serve("client", READER_FILE)).toContain(ADDED_FIELD);
      },
      SPAWN_TIMEOUT_MS,
    );

    it(
      "serves the module compiled from the file when it is found readable during that compile",
      async () => {
        const rows = await startRowsServer();
        await rows.remove(RIGHT_FILE);
        const rewrite = holdNextRewrite();
        const serving = rows.serve("client", READER_FILE);
        await rewrite.reached;

        await rows.edit(RIGHT_FILE, EDITED_RIGHT_SOURCE);
        rewrite.release();

        expect(await serving).toContain(ADDED_FIELD);
      },
      SPAWN_TIMEOUT_MS,
    );
  });

  it(
    "serves a module compiled again once a file it imports a type from becomes a module",
    async () => {
      const compilerOptions = {
        target: "esnext",
        module: "preserve",
        moduleResolution: "bundler",
        moduleDetection: "auto",
        strict: true,
        skipLibCheck: true,
        noEmit: true,
      };
      const tsconfig = JSON.stringify({ compilerOptions, include: ["app", "src"] });
      const files = { [RIGHT_FILE]: "", "tsconfig.json": tsconfig };
      const rows = await startRowsServer({}, {}, files);
      await rows.serve("client", READER_FILE);

      await rows.edit(RIGHT_FILE, EDITED_RIGHT_SOURCE);

      expect(await rows.serve("client", READER_FILE)).toContain(ADDED_FIELD);
    },
    SPAWN_TIMEOUT_MS,
  );

  it(
    "keeps a module after an edit of a file only its older text depended on",
    async () => {
      const rows = await startRowsServer();
      await rows.serve("client", READER_FILE);
      await rows.edit(READER_FILE, rowsSource("Reader", "Right", { from: "spare" }));
      await rows.serve("client", READER_FILE);
      const before = rows.loads();
      await rows.edit(RIGHT_FILE, EDITED_RIGHT_SOURCE);

      await rows.serve("client", READER_FILE);

      expect(rows.loads()).toBe(before);
    },
    SPAWN_TIMEOUT_MS,
  );

  it(
    "serves a module that imports an edited file rewritten again, with HMR off",
    async () => {
      const rows = await startRowsServer({ hmr: false });
      rows.hand("client", READER_FILE, `import "./right.js";\n${rowsSource("Reader", "Right")}`);
      await rows.serve("client", RIGHT_FILE);
      await rows.serve("client", READER_FILE);

      await rows.edit(RIGHT_FILE, EDITED_RIGHT_SOURCE);

      expect(await rows.serve("client", READER_FILE)).toContain(ADDED_FIELD);
    },
    SPAWN_TIMEOUT_MS,
  );

  describe("when files change while a module's first rewrite runs", () => {
    it.each([{ hmr: true }, { hmr: false }])(
      "serves the module compiled from the edited file it depends on, with hmr $hmr",
      async ({ hmr }) => {
        const rows = await startRowsServer(hmr ? {} : { hmr });
        const rewrite = holdNextRewrite();
        const serving = rows.serve("client", LEFT_FILE);
        await rewrite.reached;

        await rows.edit(RIGHT_FILE, EDITED_RIGHT_SOURCE);
        rewrite.release();

        expect(await serving).toContain(ADDED_FIELD);
      },
      SPAWN_TIMEOUT_MS,
    );
  });

  describe("when each environment is handed different text", () => {
    it(
      "serves each the module compiled from its own text",
      async () => {
        const rows = await startRowsServer();
        rows.hand("ssr", READER_FILE, `// ssr\n${rowsSource("Reader", "Left")}`);

        const client = await rows.serve("client", READER_FILE);
        const ssr = await rows.serve("ssr", READER_FILE);

        expect(client).toContain("storage.Right");
        expect(ssr).toContain("storage.Left");
      },
      SPAWN_TIMEOUT_MS,
    );

    it(
      "reloads the one environment whose module depends on an edited file that accepts its own updates",
      async () => {
        const accepting = "import.meta.hot?.accept();\n";
        const rows = await startRowsServer();
        rows.hand("client", READER_FILE, rowsSource("Reader", "Right", { from: "spare" }));
        rows.hand("ssr", RIGHT_FILE, `${RIGHT_SOURCE}${accepting}`);
        await rows.serve("ssr", RIGHT_FILE);
        await rows.serve("ssr", READER_FILE);
        await rows.serve("client", READER_FILE);
        const send = vi.spyOn(rows.server.environments.ssr.hot, "send");

        await rows.edit(RIGHT_FILE, `${EDITED_RIGHT_SOURCE}${accepting}`);

        await expect(
          vi.waitFor(() => {
            expect(send).toHaveBeenCalledWith(FULL_RELOAD);
          }),
        ).resolves.toBeUndefined();
      },
      SPAWN_TIMEOUT_MS,
    );

    it(
      "serves two modules that read each other when every environment requests both at once with text of its own",
      async () => {
        const rows = await startRowsServer();
        const own = { fields: "x: 0, carrot: 0" };
        rows.hand("client", LEFT_FILE, rowsSource("Left", "Right", EDITED_FIELDS));
        rows.hand("client", RIGHT_FILE, EDITED_RIGHT_SOURCE);
        rows.hand("ssr", LEFT_FILE, rowsSource("Left", "Right", own));
        rows.hand("ssr", RIGHT_FILE, rowsSource("Right", "Left", own));

        const served = await Promise.all(
          ENVIRONMENTS.flatMap((name) =>
            [LEFT_FILE, RIGHT_FILE].map((rel) => rows.serve(name, rel)),
          ),
        );

        expect(served).not.toContain(undefined);
      },
      SPAWN_TIMEOUT_MS,
    );

    it(
      "stops transforming two modules that read each other's types",
      async () => {
        const rows = await startRowsServer();
        for (const environment of ENVIRONMENTS) {
          rows.hand(environment, LEFT_FILE, `${LEFT_SOURCE}// ${environment}\n`);
          rows.hand(environment, RIGHT_FILE, `${RIGHT_SOURCE}// ${environment}\n`);
        }

        const settling = vi.waitFor(
          async () => {
            const before = rows.loads();
            await serveAll(rows);
            expect(rows.loads()).toBe(before);
          },
          { timeout: 10_000 },
        );

        await expect(settling).resolves.toBeUndefined();
      },
      SPAWN_TIMEOUT_MS,
    );
  });

  describe("over a watcher that reports the disk's changes", () => {
    /** A dev server over a new project, with the compiler processes serving its main module started. */
    interface DevServer {
      readonly root: string;
      readonly server: ViteDevServer;
      readonly processes: readonly number[];
    }

    /** The code `server` serves the client for the main module. */
    async function servedMain(server: ViteDevServer): Promise<string | undefined> {
      const result = await server.environments.client.transformRequest(`/${MAIN_FILE}`);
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
      const server = await startServer(devRoot, [...plugins(devRoot), ecstatic()], serverOptions);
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
              expect(send).toHaveBeenCalledWith(FULL_RELOAD);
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
        await expect(Promise.all(processes.map(waitUntilDead))).resolves.toBeDefined();
      },
      SPAWN_TIMEOUT_MS,
    );
  });
});
