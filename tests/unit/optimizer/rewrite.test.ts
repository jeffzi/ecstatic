import { SourceMap } from "node:module";

import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";

import { analyze } from "../../../src/plugin/optimizer/analysis/analyze.js";
import { sourceFileName } from "../../../src/plugin/optimizer/compiler.js";
import type { EmitFile } from "../../../src/plugin/optimizer/emit/emit.js";
import type { Position, ViewFacts } from "../../../src/plugin/optimizer/facts.js";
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
import {
  CASE_PRELUDE,
  EmitProject,
  everyRun,
  RUN_TIMEOUT_MS,
  type RunCase,
} from "./emit/emit-project.js";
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
import { processesStartedSince, runningProcesses } from "./processes.js";
import {
  caseFile,
  caseFiles,
  closeProject,
  killCompiler,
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

/** Imports and declares a world and two storages, for a call that holds another in an argument. */
const HOLDER_PRELUDE = `import { archetype, component, createWorld, each, query, type Storage } from "../src/ecstatic/index.js";

const Spot = component("Spot", { x: 0 });
const Pin = component("Pin", { y: 0 });
const Marker = archetype([Spot]);
const Flag = archetype([Pin]);
declare const world: ReturnType<typeof createWorld>;
declare const markers: Storage<typeof Marker>;
declare const flags: Storage<typeof Flag>;

`;

/** The path prefix of the files holding {@link HOLDER_CASES}, before their index. */
const HOLDER_STEM = "app/holder";

/** Calls that each hold an eligible call in an argument other than the callback. */
const HOLDER_CASES = [
  {
    name: "an each holding a query in its storage",
    rel: caseFile(HOLDER_STEM, 0),
    outer: "each((() =>",
    inner: "query(world",
    source: `each((() => {
    query(world, [Pin], (q) => {
        q.Pin.y += 1;
    });
    return markers;
})(), (e) => {
    e.Spot.x += 1;
});
`,
  },
  {
    name: "a query holding an each in its world",
    rel: caseFile(HOLDER_STEM, 1),
    outer: "query((() =>",
    inner: "each(flags",
    source: `query((() => {
    each(flags, (f) => {
        f.Pin.y += 1;
    });
    return world;
})(), [Spot], (q) => {
    q.Spot.x += 1;
});
`,
  },
] as const;

/**
 * Opens a scenario over a world whose one storage holds a row with Shield, then one without.
 * Position.x numbers the rows from 1, and a loop visits the last row first.
 */
const GUARDED_SCENARIO = `import { query } from "../src/ecstatic/index.js";

export function scenario(): unknown {
    const { world, storage } = guarded();
    const seen: number[] = [];
`;

/** An `each` statement of {@link GUARDED_SCENARIO} recording every row. */
const EACH_SEEN = `each(storage, (e) => { seen.push(e.Position.x); });`;

/** A `query` statement of {@link GUARDED_SCENARIO} recording every row. */
const QUERY_SEEN = `query(world, [Position], (q) => { seen.push(q.Position.x); });`;

/** A callback recording ten times the number of every row it visits. */
const TENFOLD = `(e) => { seen.push(e.Position.x * 10); }`;

/** Scenarios that each compile one call and keep another a runtime call. */
const KEPT_CALL_CASES: readonly RunCase[] = [
  {
    name: "an each spreads its storage",
    source: `${GUARDED_SCENARIO}    ${EACH_SEEN}
    const one: [typeof storage] = [storage];
    each(...one, ${TENFOLD});
    return seen;
}
`,
    expected: [2, 1, 20, 10],
  },
  {
    name: "a query spreads its target",
    source: `${GUARDED_SCENARIO}    ${EACH_SEEN}
    const target: [[typeof Position]] = [[Position]];
    query(world, ...target, ${TENFOLD});
    return seen;
}
`,
    expected: [2, 1, 20, 10],
  },
  {
    name: "an each holds an each in its storage",
    source: `${GUARDED_SCENARIO}    each((() => { ${EACH_SEEN} return storage; })(), ${TENFOLD});
    return seen;
}
`,
    expected: [2, 1, 20, 10],
  },
  {
    name: "an each holds an each in its filter",
    source: `${GUARDED_SCENARIO}    each(storage, (() => { ${EACH_SEEN} return { all: [Shield] }; })(), ${TENFOLD});
    return seen;
}
`,
    expected: [2, 1, 10],
  },
  {
    name: "a query holds an each in its world",
    source: `${GUARDED_SCENARIO}    query((() => { ${EACH_SEEN} return world; })(), [Position], ${TENFOLD});
    return seen;
}
`,
    expected: [2, 1, 20, 10],
  },
  {
    name: "an each holds a query in its storage",
    source: `${GUARDED_SCENARIO}    each((() => { ${QUERY_SEEN} return storage; })(), ${TENFOLD});
    return seen;
}
`,
    expected: [2, 1, 20, 10],
  },
];

/**
 * Opens a scenario that records the rows of a guarded storage through a compiled `each`, then holds
 * a world with two storages of one row each, whose Bag and Token fields types leave the shape
 * unresolved.
 */
const LOOSE_SCENARIO = `import { archetype, component, query } from "../src/ecstatic/index.js";

const Bag = component("Bag", { gold: 0 } as Record<string, number>);
const Token = component("Token", { value: 0 as number | string });
const Carrier = archetype([Position, Bag]);
const Holder = archetype([Position, Token]);

export function scenario(): unknown {
    const { storage } = guarded();
    const seen: unknown[] = [];
    ${EACH_SEEN}
    const world = createWorld();
    const carriers = register(world, Carrier);
    spawn(carriers, { Position: { x: 3, y: 0 }, Bag: { gold: 30 } });
    const holders = register(world, Holder);
    spawn(holders, { Position: { x: 4, y: 0 }, Token: { value: 40 } });
`;

interface LooseCase extends RunCase {
  /** The op and reason of each `each` and `query` call that keeps its runtime form. */
  readonly bails: readonly Pick<Bail, "op" | "reason">[];
}

/** Scenarios over storages with a component whose fields type leaves the shape unresolved. */
const LOOSE_CASES: readonly LooseCase[] = [
  {
    name: "an each walks a component typed by an index signature",
    source: `${LOOSE_SCENARIO}    each(carriers, (e) => { seen.push(e.Position.x); });
    return seen;
}
`,
    expected: [2, 1, 3],
    bails: [{ op: "each", reason: "SHAPE_UNRESOLVED" }],
  },
  {
    name: "an each walks a component with a field of two kinds",
    source: `${LOOSE_SCENARIO}    each(holders, (e) => { seen.push(e.Token.value); });
    return seen;
}
`,
    expected: [2, 1, 40],
    bails: [{ op: "each", reason: "SHAPE_UNRESOLVED" }],
  },
  {
    name: "a query names a component typed by an index signature",
    source: `${LOOSE_SCENARIO}    query(world, [Position, Bag], (q) => { seen.push(q.Position.x); });
    return seen;
}
`,
    expected: [2, 1, 3],
    bails: [{ op: "query", reason: "SHAPE_UNRESOLVED" }],
  },
  {
    name: "a query names a component with a field of two kinds",
    source: `${LOOSE_SCENARIO}    query(world, [Token], (q) => { seen.push(q.Token.value); });
    return seen;
}
`,
    expected: [2, 1, 40],
    bails: [{ op: "query", reason: "SHAPE_UNRESOLVED" }],
  },
  {
    name: "a query leaves its archetypes' components of unpinned kinds unnamed",
    source: `${LOOSE_SCENARIO}    query(world, [Position], (q) => { seen.push(q.Position.x); });
    return seen.toSorted();
}
`,
    expected: [1, 2, 3, 4],
    bails: [],
  },
];

const TWO_ROOTS_FILE = "app/two-roots.ts";
const BROKEN_FILE = "app/broken.ts";
const NESTED_FILE = "app/nested.ts";
const BAILING_FILE = "app/bailing.ts";
const QUERY_FILE = "app/query.ts";

/** Names a file that the project lacks. */
const ABSENT_STAR_FILE = "app/absent-star.ts";
const ABSENT_NAMED_FILE = "app/absent-named.ts";

/** Re-exports the main file. */
const LOOPING_FILE = "app/looping.ts";

/** Texts of a module that name a file the project lacks where a later edit can change its rewrite. */
const ABSENT_CASES = [
  { name: "imports each", source: 'import { each } from "./absent.js";\neach();\n' },
  {
    name: "imports each through a star re-export",
    source: 'import { each } from "./absent-star.js";\neach();\n',
  },
  {
    name: "imports each through a named re-export",
    source: 'import { each } from "./absent-named.js";\neach();\n',
  },
  {
    name: "calls each on a namespace import",
    source: 'import * as ecs from "./absent.js";\necs.each();\n',
  },
  {
    name: "calls each on a namespace import of a star re-export",
    source: 'import * as ecs from "./absent-star.js";\necs.each();\n',
  },
  {
    name: "imports the archetype of a storage",
    source: `import { each, type Storage } from "../src/ecstatic/index.js";
import type { Flag } from "./absent.js";
declare const flags: Storage<typeof Flag>;
each(flags, () => {});
`,
  },
  {
    name: "reads the archetype of a storage off an import type",
    source: `import { each, type Storage } from "../src/ecstatic/index.js";
declare const flags: Storage<typeof import("./absent.js").Flag>;
each(flags, () => {});
`,
  },
  {
    name: "destructures the archetype of a storage from an import of a star re-export",
    source: `import { each, type Storage } from "../src/ecstatic/index.js";
const { Flag } = await import("./absent-star.js");
declare const flags: Storage<typeof Flag>;
each(flags, () => {});
`,
  },
] as const;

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
    [ABSENT_STAR_FILE]: 'export * from "./absent.js";\n',
    [LOOPING_FILE]: 'export * from "./main.js";\n',
    [ABSENT_NAMED_FILE]: 'export { each } from "./absent.js";\n',
    [QUERY_FILE]: QUERY_PRELUDE + QUERY_CALL,
    ...caseFiles(
      HOLDER_STEM,
      HOLDER_CASES.map(({ source }) => source),
      HOLDER_PRELUDE,
    ),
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

/** Rewrites the main file of the project as if it held `text`. */
function rewriteText(text: string): Promise<RewrittenModule> {
  const file = path(MAIN_FILE);
  return session.withText(file, text, (held) => createRewriter(session).rewrite(held, file));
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

/** The op and reason of each `each` and `query` bail of `source`, a case file of `project`. */
async function loopBails(project: EmitProject, source: string) {
  const { rel } = await project.planned(CASE_PRELUDE + source);
  const current = await project.session.update();
  const rewriter = createRewriter(project.session);
  const { bails } = await rewriter.rewrite(current, projectPath(project.root, rel));
  return bails
    .filter(({ op }) => op === "each" || op === "query")
    .map(({ op, reason }) => ({ op, reason }));
}

/** Emits each inlining as the rewriter does, except that emitting the one at `target` throws. */
function throwingEmitAt(target: Position): RewriteSeams {
  return {
    inline: (file: EmitFile, inlining: Inlining, views: readonly ViewFacts[]) => {
      if (inlining.pos.offset === target.offset) throw new Error(THROWN);
      file.inline(inlining, views);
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

    describe("when a call holds an eligible one outside its callback", () => {
      it.each(HOLDER_CASES)(
        "compiles the held call alone and bails the outer one silently: $name",
        async ({ outer, inner, source, rel }) => {
          const rewritten = await rewriteFile(rel);

          expect(keptCalls(outputText(rewritten), [outer, inner])).toStrictEqual([outer]);
          expect(
            rewritten.bails
              .filter(({ op }) => op === "each" || op === "query")
              .map(({ reason, pos }) => ({ reason, pos })),
          ).toStrictEqual([
            {
              reason: "OP_NOT_REWRITTEN",
              pos: locate(path(rel), HOLDER_PRELUDE + source, outer),
            },
          ]);
        },
      );
    });

    describe("when a module mixes a compiled call with one that keeps its runtime form", () => {
      let project: EmitProject;

      beforeAll(async () => {
        project = await EmitProject.open();
      }, SPAWN_TIMEOUT_MS);

      afterAll(() => project.session.close());

      it.each<RunCase>([...KEPT_CALL_CASES, ...LOOSE_CASES])(
        "runs as the runtime calls do, with checks on and stripped, when $name",
        async ({ source, expected }) => {
          const results = await project.runEverySetting(source, ["hoisted"]);

          expect(results).toStrictEqual(everyRun(expected, ["hoisted"]));
        },
        RUN_TIMEOUT_MS,
      );

      it.each(LOOSE_CASES)(
        "reports each loop call it keeps, with its reason, when $name",
        async ({ source, bails }) => {
          const reported = await loopBails(project, source);

          expect(reported).toStrictEqual(bails);
        },
      );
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

    it.each(ABSENT_CASES)(
      "reports its consulted files incomplete when the module $name from a missing file",
      async ({ source }) => {
        const rewritten = await rewriteText(source);

        expect(rewritten.incomplete).toBe(true);
        expect(rewritten.missing).toStrictEqual([path("app/absent.js")]);
        expect(rewritten.consulted).not.toContain(rewritten.missing[0]);
      },
    );

    it("names no missing file for an import of a package that is not installed", async () => {
      const rewritten = await rewriteText('import { each } from "banana";\neach();\n');

      expect(rewritten.incomplete).toBe(true);
      expect(rewritten.missing).toStrictEqual([]);
    });

    it("lists the module that lacks the op a call imports from it", async () => {
      const source = 'import { each } from "./components.js";\neach();\n';

      const rewritten = await rewriteText(source);

      expect(rewritten.consulted).toStrictEqual([path(COMPONENTS_FILE)]);
    });

    it("leaves its own file out of those that lack the op a call imports", async () => {
      const source = 'import { each } from "./looping.js";\nexport {};\neach();\n';

      const rewritten = await rewriteText(source);

      expect(rewritten.consulted).toStrictEqual([path(LOOPING_FILE)]);
    });

    it.each([
      {
        name: "a member an imported object lacks",
        source: 'import { Position } from "./components.js";\nPosition.each();\n',
      },
      {
        name: "a member a namespace import has",
        source: 'import * as parts from "./components.js";\nparts.Position();\n',
      },
    ])("lists no file for a call of $name", async ({ source }) => {
      const rewritten = await rewriteText(source);

      expect(rewritten.consulted).toStrictEqual([]);
    });

    it("reports its consulted files complete when every import names a file", async () => {
      const rewritten = await rewriteFile(MAIN_FILE);

      expect(rewritten.incomplete).toBe(false);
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
          missing: [],
          incomplete: true,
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

    it(
      "rejects naming the session when its compiler process dies as the debug module loads",
      async () => {
        const before = await runningProcesses();
        const own = await openProject(mainProject());
        onTestFinished(() => own.session.close());
        const [pid] = await processesStartedSince(before);
        if (pid === undefined) throw new Error("the session started no compiler process");
        const rewriter = createRewriter(own.session, {
          analyze: async (checker, source, roots) => {
            const analysis = await analyze(checker, source, roots);
            await killCompiler(own.session, pid);
            return analysis;
          },
        });

        const rewriting = rewriter.rewrite(own.view, projectPath(own.root, MAIN_FILE));

        await expect(rewriting).rejects.toBeInstanceOf(SessionEndedError);
        await expect(rewriting).rejects.toThrow(/exited/u);
        await expect(rewriting).rejects.toThrow(own.session.tsconfig);
      },
      SPAWN_TIMEOUT_MS,
    );

    it(
      "rewrites from a view that later updates supersede meanwhile, then releases it",
      async () => {
        const own = await openProject(mainProject());
        onTestFinished(() => own.session.close());
        const main = projectPath(own.root, MAIN_FILE);
        const rewriter = createRewriter(own.session, {
          analyze: async (checker, source, roots) => {
            await own.session.update({ [main]: "export {};\n" });
            await own.session.update();
            return analyze(checker, source, roots);
          },
        });

        const rewritten = await rewriter.rewrite(own.view, main);

        expect(occurrences(outputText(rewritten), ROW_LOOP)).toBe(2);
        await expect(own.view.sourceFile(main)).rejects.toThrow(/later update/u);
      },
      SPAWN_TIMEOUT_MS,
    );

    it(
      "copies DEBUG from the runtime of each project's own root",
      async () => {
        const settings = ["71 > 13", "13 > 71"];
        const projects = await Promise.all(
          settings.map((setting) =>
            openProject(
              mainProject({ [DEBUG_FILE]: `export const DEBUG: boolean = ${setting};\n` }),
            ),
          ),
        );
        onTestFinished(async () => {
          await Promise.all(projects.map((project) => project.session.close()));
        });

        const rewritten = await Promise.all(
          projects.map((project) =>
            createRewriter(project.session).rewrite(
              project.view,
              projectPath(project.root, MAIN_FILE),
            ),
          ),
        );

        expect(rewritten.map((module) => keptCalls(outputText(module), settings))).toStrictEqual([
          ["71 > 13"],
          ["13 > 71"],
        ]);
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
