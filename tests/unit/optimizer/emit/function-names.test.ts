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
const Hooked = archetype([Hook]);

const stored = () => 1;

export function scenario(): unknown {
    const storage = register(createWorld(), Hooked);
    spawn(storage, {});
    const none: unknown = undefined;
    const names = {
        "default": none,
        "renamed default": none,
        "default bound to a pattern": none,
        "assignment": none,
        "assignment to a boolean field used as a value": none,
        "set": none,
        "record key": none,
    };
    each(storage, (e) => {
        const { run = OPERAND, "end": renamed = OPERAND } = e.Hook;
        names["default"] = run.name;
        names["renamed default"] = renamed.name;
        const { run: { name: destructured } = OPERAND } = e.Hook;
        names["default bound to a pattern"] = destructured;
        e.Hook.run = OPERAND;
        names["assignment"] = e.Hook.run.name;
        const yielded: unknown = (e.Hook.on = (OPERAND) as unknown as boolean);
        names["assignment to a boolean field used as a value"] = (yielded as Named).name;
        set(storage, e.id, Hook.run, OPERAND);
        names["set"] = e.Hook.run.name;
        set(storage, e.id, Hook, { run: OPERAND });
        names["record key"] = e.Hook.run.name;
    });
    return names;
}
`;

/** The rules that store a value in {@link STORING_SOURCE}, which a call left to the runtime never applies. */
const STORING_RULES: readonly Rule[] = [
  "write-required-field",
  "row-set-required",
  "row-set-record",
];

/** The case file's text after the shared prelude, storing `operand`. */
function storing(operand: string): string {
  return STORING_SOURCE.replaceAll(OPERAND, operand);
}

/** The names the runtime gives an anonymous function or class stored through each form. */
const ANONYMOUS_NAMES = {
  default: "run",
  "renamed default": "renamed",
  "default bound to a pattern": "",
  assignment: "",
  "assignment to a boolean field used as a value": "",
  set: "",
  "record key": "run",
};

describe("EmitFile", () => {
  describe("inline", () => {
    describe("when the body stores a function or class", () => {
      it.each([
        { operand: "() => 1" },
        { operand: "function () { return 1; }" },
        { operand: "class {}" },
        { operand: "((() => 1) as Named)!" },
        { operand: "<Named>(class {} satisfies Named)" },
      ])(
        "gives $operand the name it has at runtime",
        async ({ operand }) => {
          const text = storing(operand);

          const { applied } = await project.rewrite(CASE_PRELUDE + text);
          const results = await project.runEveryMode(text);

          expect(applied).toStrictEqual(expect.arrayContaining([...STORING_RULES]));
          expect(results).toStrictEqual(everyMode(ANONYMOUS_NAMES));
        },
        RUN_TIMEOUT_MS,
      );

      it.each([
        // A named function is never undefined, so a record entry stores it without a test.
        { operand: "function named() { return 1; }", like: '{ name: "stored" }' },
        // A comma hides the function, so a record entry tests for undefined, as it does for a name.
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
