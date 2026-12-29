import { readFileSync } from "node:fs";

import type { PluginOption, ServerOptions, ViteDevServer } from "vite";
import { afterAll, describe, expect, it, onTestFinished, vi } from "vitest";

import ecstatic from "../../../src/plugin/vite.js";
import { COMPONENTS_FILE, MAIN_FILE, mainProject } from "../optimizer/main-project.js";
import { ROW_LOOP } from "../optimizer/printed.js";
import { processesStartedSince, runningProcesses, waitUntilDead } from "../optimizer/processes.js";
import { projectPath, SPAWN_TIMEOUT_MS } from "../optimizer/project.js";
import {
  ADDED_FIELD,
  EDITED_COMPONENTS,
  EDITED_FIELDS,
  EDITED_RIGHT_SOURCE,
  ENVIRONMENTS,
  FULL_RELOAD,
  holdNextRewrite,
  LEFT_FILE,
  LEFT_SOURCE,
  loadsAfterUnrelatedEdit,
  READER_FILE,
  RIGHT_FILE,
  RIGHT_SOURCE,
  rowsSource,
  type RowsServer,
  serveAll,
  SPARE_FILE,
  staleFirstLoad,
  startRowsServer,
} from "./rows-server.js";
import { createProject, removeTempDirs, writeFixture } from "./tsconfig-fixtures.js";
import { startServer } from "./vite-host.js";

/** How long a dev server may take to see a change on disk and act on it. */
const REBUILD_TIMEOUT_MS = 15_000;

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

    it(
      "compiles the module again after any edit while an import of its newer text names no file",
      async () => {
        const rows = await startRowsServer();
        const late = await startLateTransform(rows, READER_FILE, rowsSource("Reader", "Right"));
        await rows.edit(READER_FILE, rowsSource("Reader", "Right", { from: "missing" }));
        await rows.serve("client", READER_FILE);
        late.release();
        await late.done;

        const loaded = await loadsAfterUnrelatedEdit(rows);

        expect(loaded).toBe(1);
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

    it(
      "compiles the module again after an edit of a file it never reads",
      async () => {
        const rows = await startRowsServer();
        await rows.remove(RIGHT_FILE);
        await rows.serve("client", READER_FILE);

        const loaded = await loadsAfterUnrelatedEdit(rows);

        expect(loaded).toBe(1);
      },
      SPAWN_TIMEOUT_MS,
    );

    describe("when the module was compiled again with the file found", () => {
      /** Starts a dev server that served the reader without the right module, then with it. */
      async function startWithFoundFile(): Promise<RowsServer> {
        const rows = await startRowsServer();
        await rows.remove(RIGHT_FILE);
        await rows.serve("client", READER_FILE);
        await rows.edit(RIGHT_FILE, RIGHT_SOURCE);
        await rows.serve("client", READER_FILE);
        return rows;
      }

      it(
        "keeps the module after an edit of a file it never reads",
        async () => {
          const rows = await startWithFoundFile();

          const loaded = await loadsAfterUnrelatedEdit(rows);

          expect(loaded).toBe(0);
        },
        SPAWN_TIMEOUT_MS,
      );

      it(
        "serves the module compiled again after an edit of the found file",
        async () => {
          const rows = await startWithFoundFile();

          await rows.edit(RIGHT_FILE, EDITED_RIGHT_SOURCE);

          expect(await rows.serve("client", READER_FILE)).toContain(ADDED_FIELD);
        },
        SPAWN_TIMEOUT_MS,
      );

      it(
        "compiles the module again after any edit once the file is deleted again",
        async () => {
          const rows = await startWithFoundFile();
          await rows.remove(RIGHT_FILE);
          await rows.serve("client", READER_FILE);

          const loaded = await loadsAfterUnrelatedEdit(rows);

          expect(loaded).toBe(1);
        },
        SPAWN_TIMEOUT_MS,
      );
    });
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
