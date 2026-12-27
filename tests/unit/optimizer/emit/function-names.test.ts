import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Rule } from "../../../../src/plugin/optimizer/emit/catalog.js";
import { closeProject, SPAWN_TIMEOUT_MS } from "../project.js";
import { CASE_PRELUDE, EmitProject, everyMode, RUN_TIMEOUT_MS } from "./emit-project.js";

let project: EmitProject;

beforeAll(async () => {
  project = await EmitProject.open();
}, SPAWN_TIMEOUT_MS);

afterAll(() => closeProject(project.session));

/** What stands for the stored value in {@link STORING_SOURCE}. */
const OPERAND = "OPERAND";

/** Stores the operand through each form the rewrite lowers and returns the name each stored value has. */
const STORING_SOURCE = `import { archetype, component, ref, set } from "../src/ecstatic/index.js";

interface Named {
    readonly name: string;
}

const Hook = component("Hook", { run: ref<Named>(), end: ref<Named>(), on: false });
const Spare = component("Spare", { run: ref<Named>() });
const Extra = component("Extra", { run: ref<Named>() });
const Hooked = archetype([Hook, Spare], [Extra]);

const stored = () => 1;

export function scenario(): unknown {
    const world = createWorld();
    const storage = register(world, Hooked);
    spawn(storage, {});
    const names: Record<string, unknown> = {};
    each(storage, ({ Hook: { run = OPERAND, "end": renamed = OPERAND } }) => {
        names["parameter default"] = run.name;
        names["renamed parameter default"] = renamed.name;
    });
    each(storage, (e) => {
        const { run = OPERAND, "end": renamed = OPERAND } = e.Hook;
        names["default"] = run.name;
        names["renamed default"] = renamed.name;
        const { run: { name: destructured } = OPERAND } = e.Hook;
        names["default bound to a pattern"] = destructured;
        e.Hook.run = OPERAND;
        names["assignment"] = e.Hook.run.name;
        names["assignment used as a value"] = (e.Hook.run = OPERAND).name;
        const yielded: unknown = (e.Hook.on = (OPERAND) as unknown as boolean);
        names["assignment to a boolean field used as a value"] = (yielded as Named).name;
        e.Spare.run ??= OPERAND;
        names["nullish assignment"] = e.Spare.run.name;
        set(storage, e.id, Hook.run, OPERAND);
        names["set"] = e.Hook.run.name;
        set(world, e.id, Hook.run, OPERAND);
        names["set on the world"] = e.Hook.run.name;
        set(storage, e.id, Hook, { run: OPERAND, "end": OPERAND });
        names["record key"] = e.Hook.run.name;
        names["quoted record key"] = e.Hook.end.name;
        enable(storage, e.id, Extra, { run: OPERAND });
        if (e.Extra) names["enable record key"] = e.Extra.run.name;
    });
    return names;
}
`;

/** The rules that store a value in {@link STORING_SOURCE}, which a call left to the runtime never applies. */
const STORING_RULES: readonly Rule[] = [
  "write-required-field",
  "row-set-required",
  "row-set-record",
  "row-enable-values",
  "row-world-form",
];

/** The case file's text after the shared prelude, storing `operand`. */
function storing(operand: string): string {
  return STORING_SOURCE.replaceAll(OPERAND, operand);
}

/** The names the runtime gives an anonymous function or class stored through each form. */
const ANONYMOUS_NAMES = {
  "parameter default": "run",
  "renamed parameter default": "renamed",
  default: "run",
  "renamed default": "renamed",
  "default bound to a pattern": "",
  assignment: "",
  "assignment used as a value": "",
  "assignment to a boolean field used as a value": "",
  "nullish assignment": "",
  set: "",
  "set on the world": "",
  "record key": "run",
  "quoted record key": "end",
  "enable record key": "run",
};

/** The names of a value that has `name` whichever form stores it. */
function alwaysNamed(name: string): Record<string, string> {
  return Object.fromEntries(Object.keys(ANONYMOUS_NAMES).map((form) => [form, name]));
}

describe("EmitFile", () => {
  describe("inline", () => {
    describe("when the body stores a function or class", () => {
      it.each<{ operand: string; names: Record<string, string> }>([
        { operand: "() => 1", names: ANONYMOUS_NAMES },
        { operand: "function () { return 1; }", names: ANONYMOUS_NAMES },
        { operand: "class {}", names: ANONYMOUS_NAMES },
        { operand: "((() => 1) as Named)!", names: ANONYMOUS_NAMES },
        { operand: "<Named>(class {} satisfies Named)", names: ANONYMOUS_NAMES },
        { operand: 'class { static name = "own"; }', names: alwaysNamed("own") },
        { operand: "function named() { return 1; }", names: alwaysNamed("named") },
        { operand: "(0, () => 1)", names: alwaysNamed("") },
      ])(
        "gives $operand the name it has at runtime",
        async ({ operand, names }) => {
          const text = storing(operand);

          const { applied } = await project.rewrite(CASE_PRELUDE + text);
          const results = await project.runEveryMode(text);

          expect(applied).toStrictEqual(expect.arrayContaining([...STORING_RULES]));
          expect(results).toStrictEqual(everyMode(names));
        },
        RUN_TIMEOUT_MS,
      );

      it.each([
        // Neither can be undefined, so a record entry stores both without a test for it.
        { operand: "function named() { return 1; }", like: '{ name: "stored" }' },
        { operand: "(0, () => 1)", like: "stored" },
      ])("stores $operand with the code that stores $like", async ({ operand, like }) => {
        const mode = "realloc-safe";
        const { text: want } = await project.rewrite(CASE_PRELUDE + storing(like), { mode });

        const { text } = await project.rewrite(CASE_PRELUDE + storing(operand), { mode });

        expect(text.replaceAll(operand, like)).toBe(want);
      });

      // Asserted on the text: the case modules run compiled with esbuild's `keepNames`, which names a
      // function under a plain `__proto__` key where an engine does not.
      it("names the default of a binding called __proto__ through a computed key", async () => {
        const source = storing("stored").replace(
          "const { run = stored,",
          "const { run: __proto__ = () => 1 } = e.Hook;\n        const { run = stored,",
        );

        const { text } = await project.rewrite(CASE_PRELUDE + source);

        expect(text).toContain('{ ["__proto__"]: () => 1 }.__proto__');
      });
    });
  });
});
