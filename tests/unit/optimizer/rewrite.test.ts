import { SourceMap } from "node:module";

import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";

import { analyze } from "../../../src/plugin/optimizer/analysis/analyze.js";
import { sourceFileName } from "../../../src/plugin/optimizer/compiler.js";
import type { EmitFile } from "../../../src/plugin/optimizer/emit/emit.js";
import type { Position, ViewUse } from "../../../src/plugin/optimizer/facts.js";
import type { Bail, Inlining } from "../../../src/plugin/optimizer/plan.js";
import {
  createRewriter,
  type RewriteSeams,
  type RewrittenModule,
} from "../../../src/plugin/optimizer/rewrite.js";
import {
  type ProjectView,
  type Session,
  SessionEndedError,
} from "../../../src/plugin/optimizer/session.js";
import { locate } from "./locate.js";
import {
  ASYNC_CALL,
  callPosition,
  COMPONENTS_FILE,
  DEBUG_FILE,
  HEALTH_FILE,
  MAIN_FILE,
  MAIN_SOURCE,
  mainProject,
  MOVERS_CALL,
  STATUES_CALL,
} from "./main-project.js";
import { ROW_LOOP } from "./printed.js";
import {
  closeProject,
  openProject,
  projectPath,
  runtimeCopy,
  runtimeProject,
  SPAWN_TIMEOUT_MS,
} from "./project.js";

/** The second ecstatic package root of the project, beside the project's own. */
const VENDOR_ROOT = "vendor/ecstatic";

/** An ecstatic package root whose runtime has no `src/ecstatic/debug.ts`. */
const BROKEN_ROOT = "vendor/broken";

/** Ends the `src/ecstatic/debug.ts` of {@link VENDOR_ROOT}, so its text differs from the project's own. */
const VENDOR_DEBUG_MARK = "// The vendored copy.\n";

/** Imports and declares a storage over the project's runtime and one over {@link VENDOR_ROOT}'s. */
const TWO_ROOTS_PRELUDE = `import { archetype, component, each, type Storage } from "../src/ecstatic/index.js";
import {
    archetype as vendorArchetype,
    component as vendorComponent,
    each as vendorEach,
    type Storage as VendorStorage,
} from "../vendor/ecstatic/src/ecstatic/index.js";

const Spot = component("Spot", { x: 0 });
const Marker = archetype([Spot]);
declare const markers: Storage<typeof Marker>;
const Pin = vendorComponent("Pin", { y: 0 });
const Flag = vendorArchetype([Pin]);
declare const flags: VendorStorage<typeof Flag>;

`;

const MARKERS_CALL = "each(markers";
const FLAGS_CALL = "vendorEach(flags";

/** A call over the vendored runtime, then one over the project's own. */
const TWO_ROOTS_SOURCE = `${TWO_ROOTS_PRELUDE}vendorEach(flags, (e) => {
    e.Pin.y += 1;
});
each(markers, (e) => {
    e.Spot.x += 1;
});
`;

/** Two eligible `each` calls over the runtime under {@link BROKEN_ROOT}. */
const BROKEN_SOURCE = `import { archetype, component, each, type Storage } from "../${BROKEN_ROOT}/src/ecstatic/index.js";

const Spot = component("Spot", { x: 0 });
const Pin = component("Pin", { y: 0 });
const Marker = archetype([Spot]);
const Flag = archetype([Pin]);
declare const markers: Storage<typeof Marker>;
declare const flags: Storage<typeof Flag>;

each(markers, (e) => {
    e.Spot.x += 1;
});
each(flags, (e) => {
    e.Pin.y += 1;
});
`;

/** An eligible `each` call, then one whose callback holds an eligible nested call. */
const NESTED_SOURCE = `import { archetype, component, each, type Storage } from "../src/ecstatic/index.js";

const Spot = component("Spot", { x: 0 });
const Pin = component("Pin", { y: 0 });
const Marker = archetype([Spot]);
const Flag = archetype([Pin]);
declare const markers: Storage<typeof Marker>;
declare const flags: Storage<typeof Flag>;

each(markers, (e) => {
    e.Spot.x += 1;
});
each(markers, () => {
    each(flags, (f) => {
        f.Pin.y += 1;
    });
});
`;

/** The nested call of {@link NESTED_SOURCE}. */
const NESTED_CALL = "each(flags";

/** One `each` call, which the async callback bails. */
const BAILING_SOURCE = `import { archetype, each, type Storage } from "../src/ecstatic/index.js";
import { Position, Velocity } from "./components.js";

const Mover = archetype([Position, Velocity]);
declare const movers: Storage<typeof Mover>;

each(movers, async (e) => {
    e.Position.x = 1;
});
`;

/** Imports and declares a world and a component. */
const QUERY_PRELUDE = `import { component, createWorld, query } from "../src/ecstatic/index.js";

const Spot = component("Spot", { x: 0 });
declare const world: ReturnType<typeof createWorld>;

`;

/** An eligible `query` call. */
const QUERY_CALL = `query(world, [Spot], (q) => {
    q.Spot.x += 1;
});
`;

const TWO_ROOTS_FILE = "app/two-roots.ts";
const BROKEN_FILE = "app/broken.ts";
const NESTED_FILE = "app/nested.ts";
const BAILING_FILE = "app/bailing.ts";
const QUERY_FILE = "app/query.ts";

/** What the throwing seams throw. */
const THROWN = "banana split";

/** The main project, plus the case files and the two runtime copies they import. */
function projectFiles(): Record<string, string> {
  const runtime = runtimeProject();
  const vendor = runtimeCopy(runtime, VENDOR_ROOT);
  vendor[`${VENDOR_ROOT}/${DEBUG_FILE}`] += VENDOR_DEBUG_MARK;
  const broken = runtimeCopy(runtime, BROKEN_ROOT);
  delete broken[`${BROKEN_ROOT}/${DEBUG_FILE}`];
  return mainProject({
    ...vendor,
    ...broken,
    [TWO_ROOTS_FILE]: TWO_ROOTS_SOURCE,
    [BROKEN_FILE]: BROKEN_SOURCE,
    [NESTED_FILE]: NESTED_SOURCE,
    [BAILING_FILE]: BAILING_SOURCE,
    [QUERY_FILE]: QUERY_PRELUDE + QUERY_CALL,
  });
}

let root: string;
let session: Session;
let view: ProjectView;

beforeAll(async () => {
  ({ root, session, view } = await openProject(projectFiles()));
}, SPAWN_TIMEOUT_MS);

afterAll(() => closeProject(session));

/** The slash-separated `rel` as an absolute path in the project. */
function path(rel: string): string {
  return projectPath(root, rel);
}

/** Rewrites the project file at `rel` with a rewriter over `seams`. */
function rewriteFile(rel: string, seams?: RewriteSeams): Promise<RewrittenModule> {
  return createRewriter(session, seams).rewrite(view, path(rel));
}

/** The text of the output of `rewritten`, empty when the module is left unchanged. */
function outputText(rewritten: RewrittenModule): string {
  return rewritten.output?.text ?? "";
}

/** The reason, position, and detail of each `each` bail of `bails`, in order; the other ops bail silently. */
function eachBails(bails: readonly Bail[]) {
  return bails
    .filter(({ op }) => op === "each")
    .map(({ reason, pos, detail }) => ({ reason, pos, detail }));
}

/** The op, reason, position, and detail of each bail of `bails`, in order. */
function bailsOf(bails: readonly Bail[]) {
  return bails.map(({ op, reason, pos, detail }) => ({ op, reason, pos, detail }));
}

/** The `INTERNAL` bails of `bails`, in order. */
function internalBails(bails: readonly Bail[]) {
  return eachBails(bails).filter(({ reason }) => reason === "INTERNAL");
}

/** The calls of `calls` that `text` still holds, in order. */
function keptCalls(text: string, calls: readonly string[]): string[] {
  return calls.filter((call) => text.includes(call));
}

/** How many times `token` occurs in `text`. */
function occurrences(text: string, token: string): number {
  return text.split(token).length - 1;
}

/** The 0-based line and UTF-16 column of `index` in `text`. */
function positionIn(text: string, index: number): { line: number; column: number } {
  const before = text.slice(0, index);
  const line = before.split("\n").length - 1;
  return { line, column: index - (before.lastIndexOf("\n") + 1) };
}

/** Emits each inlining as the rewriter does, except that emitting the one at `target` throws. */
function throwingEmitAt(target: Position): RewriteSeams {
  return {
    inline: (file: EmitFile, inlining: Inlining, uses: readonly ViewUse[]) => {
      if (inlining.pos.offset === target.offset) throw new Error(THROWN);
      file.inline(inlining, uses);
    },
  };
}

describe("createRewriter", () => {
  describe("rewrite", () => {
    describe("when the module has eligible sites", () => {
      it("turns each eligible call into its own loop and keeps the bailing one", async () => {
        const rewritten = await rewriteFile(MAIN_FILE);

        const text = outputText(rewritten);
        expect(occurrences(text, ROW_LOOP)).toBe(2);
        expect(keptCalls(text, [MOVERS_CALL, STATUES_CALL, ASYNC_CALL])).toStrictEqual([
          ASYNC_CALL,
        ]);
        expect(bailsOf(rewritten.bails)).toStrictEqual([
          {
            op: "archetype",
            reason: "NOT_STATEMENT",
            pos: callPosition(root, "archetype([Position, Velocity])"),
            detail: undefined,
          },
          {
            op: "archetype",
            reason: "NOT_STATEMENT",
            pos: callPosition(root, "archetype([Position, Health])"),
            detail: undefined,
          },
          {
            op: "each",
            reason: "CALLBACK_ASYNC",
            pos: callPosition(root, ASYNC_CALL),
            detail: undefined,
          },
        ]);
      });

      it("maps the second row loop to its call", async () => {
        const expected = callPosition(root, STATUES_CALL);

        const rewritten = await rewriteFile(MAIN_FILE);

        const text = outputText(rewritten);
        const map = rewritten.output?.map;
        const { line, column } = positionIn(text, text.lastIndexOf(ROW_LOOP));
        expect(map?.sourcesContent).toStrictEqual([MAIN_SOURCE]);
        expect(
          map === undefined ? undefined : new SourceMap(map).findEntry(line, column),
        ).toMatchObject({
          originalLine: expected.line - 1,
          originalColumn: expected.column - 1,
        });
      });

      it("lists the declaration files its sites consulted and the debug module its guards copy DEBUG from", async () => {
        const rewritten = await rewriteFile(MAIN_FILE);

        expect(rewritten.consulted).toStrictEqual(
          [
            COMPONENTS_FILE,
            HEALTH_FILE,
            "src/ecstatic/archetype.ts",
            "src/ecstatic/component.ts",
            DEBUG_FILE,
            "src/ecstatic/world.ts",
          ]
            .map(path)
            .toSorted(),
        );
      });
    });

    describe("when the module has no eligible site", () => {
      it("leaves it unchanged and lists its bails", async () => {
        const at = (call: string) => locate(path(BAILING_FILE), BAILING_SOURCE, call);

        const rewritten = await rewriteFile(BAILING_FILE);

        expect(rewritten.output).toBeUndefined();
        expect(bailsOf(rewritten.bails)).toStrictEqual([
          { op: "archetype", reason: "NOT_STATEMENT", pos: at("archetype("), detail: undefined },
          { op: "each", reason: "CALLBACK_ASYNC", pos: at("each(movers"), detail: undefined },
        ]);
      });

      it("lists the declaration files its sites consulted", async () => {
        const rewritten = await rewriteFile(BAILING_FILE);

        expect(rewritten.consulted).toStrictEqual(
          [
            COMPONENTS_FILE,
            "src/ecstatic/archetype.ts",
            "src/ecstatic/component.ts",
            "src/ecstatic/world.ts",
          ]
            .map(path)
            .toSorted(),
        );
      });
    });

    describe("when the module holds an eligible query", () => {
      it("names query in the INTERNAL bail when emitting it throws", async () => {
        const target = locate(path(QUERY_FILE), QUERY_PRELUDE + QUERY_CALL, "query(world");

        const rewritten = await rewriteFile(QUERY_FILE, throwingEmitAt(target));

        expect(rewritten.output).toBeUndefined();
        expect(bailsOf(rewritten.bails).filter(({ op }) => op === "query")).toStrictEqual([
          { op: "query", reason: "INTERNAL", pos: target, detail: THROWN },
        ]);
      });
    });

    describe("when one site fails", () => {
      it("keeps its call when emitting it throws and rewrites the other sites", async () => {
        const target = callPosition(root, MOVERS_CALL);

        const rewritten = await rewriteFile(MAIN_FILE, throwingEmitAt(target));

        const text = outputText(rewritten);
        expect(occurrences(text, ROW_LOOP)).toBe(1);
        expect(keptCalls(text, [MOVERS_CALL, STATUES_CALL, ASYNC_CALL])).toStrictEqual([
          MOVERS_CALL,
          ASYNC_CALL,
        ]);
        expect(internalBails(rewritten.bails)).toStrictEqual([
          { reason: "INTERNAL", pos: target, detail: THROWN },
        ]);
      });

      it("keeps a nested call when emitting it throws and rewrites the other sites", async () => {
        const target = locate(path(NESTED_FILE), NESTED_SOURCE, NESTED_CALL);

        const rewritten = await rewriteFile(NESTED_FILE, throwingEmitAt(target));

        const text = outputText(rewritten);
        expect(occurrences(text, ROW_LOOP)).toBe(1);
        expect(text).toContain(NESTED_CALL);
        expect(internalBails(rewritten.bails)).toStrictEqual([
          { reason: "INTERNAL", pos: target, detail: THROWN },
        ]);
      });
    });

    describe("when emitting every site throws", () => {
      it("leaves the module unchanged and reports INTERNAL at each would-be rewrite", async () => {
        const seams: RewriteSeams = {
          inline: () => {
            throw new Error(THROWN);
          },
        };

        const rewritten = await rewriteFile(MAIN_FILE, seams);

        expect(rewritten.output).toBeUndefined();
        expect(internalBails(rewritten.bails)).toStrictEqual([
          { reason: "INTERNAL", pos: callPosition(root, MOVERS_CALL), detail: THROWN },
          { reason: "INTERNAL", pos: callPosition(root, STATUES_CALL), detail: THROWN },
        ]);
        expect(rewritten.consulted).not.toContain(path(DEBUG_FILE));
      });
    });

    it("keeps a call that resolves to another package root than the file's first rewrite", async () => {
      const copiedRoot = path(VENDOR_ROOT);
      const debugs = [copiedRoot, root].map((dir) => projectPath(dir, DEBUG_FILE));

      const rewritten = await rewriteFile(TWO_ROOTS_FILE);

      const text = outputText(rewritten);
      expect(text).toContain(ROW_LOOP);
      expect(keptCalls(text, [FLAGS_CALL, MARKERS_CALL])).toStrictEqual([MARKERS_CALL]);
      expect(eachBails(rewritten.bails)).toStrictEqual([
        {
          reason: "INTERNAL",
          pos: locate(path(TWO_ROOTS_FILE), TWO_ROOTS_SOURCE, MARKERS_CALL),
          detail: expect.any(String),
        },
      ]);
      const detail = eachBails(rewritten.bails)[0]?.detail ?? "";
      expect(detail.split(copiedRoot).map((part) => part.includes(root))).toStrictEqual([
        true,
        false,
      ]);
      expect(debugs.filter((file) => rewritten.consulted.includes(file))).toStrictEqual([
        projectPath(copiedRoot, DEBUG_FILE),
      ]);
    });

    describe("when analyzing the file throws", () => {
      const seams: RewriteSeams = {
        analyze: async (checker, source, roots) => {
          if (sourceFileName(source) === path(MAIN_FILE)) throw new Error(THROWN);
          return analyze(checker, source, roots);
        },
      };

      it("leaves it unchanged and reports one file-level INTERNAL at the file's start", async () => {
        const rewritten = await rewriteFile(MAIN_FILE, seams);

        expect(rewritten).toStrictEqual({
          output: undefined,
          bails: [],
          fileBail: {
            reason: "INTERNAL",
            pos: { file: path(MAIN_FILE), offset: 0, line: 1, column: 1 },
            detail: THROWN,
          },
          consulted: [],
        });
      });
    });

    it(
      "rejects naming the session when it closes and analysis then fails for another reason",
      async () => {
        const own = await openProject(mainProject());
        onTestFinished(() => own.session.close());
        const rewriter = createRewriter(own.session, {
          analyze: async () => {
            await own.session.close();
            throw new Error(THROWN);
          },
        });

        const rewriting = rewriter.rewrite(own.view, projectPath(own.root, MAIN_FILE));

        await expect(rewriting).rejects.toBeInstanceOf(SessionEndedError);
        await expect(rewriting).rejects.toThrow(/closed/u);
        await expect(rewriting).rejects.toThrow(own.session.tsconfig);
      },
      SPAWN_TIMEOUT_MS,
    );

    it("keeps every call and reports INTERNAL at each would-be rewrite when the debug module is missing", async () => {
      const detail = expect.stringContaining(projectPath(path(BROKEN_ROOT), DEBUG_FILE));

      const rewritten = await rewriteFile(BROKEN_FILE);

      expect(rewritten.output).toBeUndefined();
      expect(eachBails(rewritten.bails)).toStrictEqual([
        {
          reason: "INTERNAL",
          pos: locate(path(BROKEN_FILE), BROKEN_SOURCE, "each(markers"),
          detail,
        },
        { reason: "INTERNAL", pos: locate(path(BROKEN_FILE), BROKEN_SOURCE, "each(flags"), detail },
      ]);
    });

    it("gives identical output when it rewrites the same module again", async () => {
      const rewriter = createRewriter(session);
      const first = await rewriter.rewrite(view, path(MAIN_FILE));

      const again = await rewriter.rewrite(view, path(MAIN_FILE));

      expect(again).toStrictEqual(first);
    });
  });
});
