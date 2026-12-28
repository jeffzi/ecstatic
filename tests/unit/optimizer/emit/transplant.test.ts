import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { closeProject, SPAWN_TIMEOUT_MS } from "../project.js";
import { EmitProject, everyMode, RUN_TIMEOUT_MS, THREE_MOVERS } from "./emit-project.js";

let project: EmitProject;

beforeAll(async () => {
  project = await EmitProject.open();
}, SPAWN_TIMEOUT_MS);

afterAll(() => closeProject(project.session));

describe("EmitFile", () => {
  describe("inline", () => {
    it.each([
      {
        name: "return; ends the row and the loop runs the next one",
        source: `${THREE_MOVERS}    const seen: number[] = [];
    each(movers, (e) => {
        if (e.Position.x === 2) {
            return;
        }
        seen.push(e.Position.x);
    });
    return seen;
}
`,
        expected: [3, 1],
      },
      {
        name: "return expr runs expr, an object-literal or function-expression value included",
        source: `${THREE_MOVERS}    const trace: unknown[] = [];
    const note = (value: unknown): unknown => {
        trace.push(value);
        return value;
    };
    each(movers, (e) => {
        if (e.Position.x === 1) {
            return { at: note(e.Position.x), twice: note(e.Position.x * 2) };
        }
        if (e.Position.x === 2) {
            return function () {
                trace.push("never");
            };
        }
        return note(e.Position.x * 10);
    });
    return trace;
}
`,
        expected: [30, 1, 2],
      },

      {
        name: "return expr runs a class expression's static blocks",
        source: `${THREE_MOVERS}    const seen: number[] = [];
    each(movers, (e) => {
        if (e.Position.x === 2) {
            return class {
                static {
                    seen.push(e.Position.x * 10);
                }
            };
        }
        seen.push(e.Position.x);
    });
    return seen;
}
`,
        expected: [3, 20, 1],
      },
      {
        name: "a var list declares and assigns each binding in order, in the body and a for initializer",
        source: `${THREE_MOVERS}    const seen: unknown[] = [];
    each(movers, (e) => {
        var a = e.Position.x, b = a * 10, c: number | undefined;
        seen.push(a, b, typeof c);
        for (var j = 0, k = e.Position.x; j < k; j++) {}
        seen.push(j, k);
    });
    return seen;
}
`,
        expected: [3, 30, "undefined", 3, 3, 2, 20, "undefined", 2, 2, 1, 10, "undefined", 1, 1],
      },
      {
        name: "a var object pattern binds keyed, defaulted, and nested values",
        source: `${THREE_MOVERS}    const seen: unknown[] = [];
    const pick = (x: number): { k?: number; m?: { w?: number }; rows: { k?: number[] }[] } =>
        x === 2 ? { k: 5, rows: [{ k: [7] }, {}] } : x === 1 ? { m: {}, rows: [{ k: [7] }, {}] } : { rows: [{ k: [7] }, {}] };
    each(movers, (e) => {
        var { k: v = e.Position.x * 10, m: { w: deep = -1 } = { w: e.Position.x } } = pick(e.Position.x);
        const found: number[] = [];
        for (var { k: [a] = [e.Position.x + 100] } of pick(e.Position.x).rows) found.push(a);
        seen.push(v, deep, found, a);
    });
    return seen;
}
`,
        expected: [30, 3, [7, 103], 103, 5, 2, [7, 102], 102, 10, -1, [7, 101], 101],
      },
      {
        name: "a return under a nested loop or switch continues the row loop, not the inner statement",
        source: `${THREE_MOVERS}    const seen: string[] = [];
    each(movers, (e) => {
        for (let k = 0; k < 3; k++) {
            if (k === 1 && e.Position.x === 2) {
                return;
            }
            seen.push(e.Position.x + ":" + k);
        }
        switch (e.Position.x) {
            case 3:
                return;
            default:
                seen.push(e.Position.x + ":end");
        }
        seen.push(e.Position.x + ":after");
    });
    return seen;
}
`,
        expected: ["3:0", "3:1", "3:2", "2:0", "1:0", "1:1", "1:2", "1:end", "1:after"],
      },
      {
        name: "returns in nested functions are untouched",
        source: `${THREE_MOVERS}    const seen: number[] = [];
    each(movers, (e) => {
        const double = (v: number): number => {
            return v * 2;
        };
        function triple(v: number): number {
            return v * 3;
        }
        const half = {
            of(v: number): number {
                return v / 2;
            },
        };
        seen.push(double(e.Position.x), triple(e.Position.x), half.of(e.Position.x));
    });
    return seen;
}
`,
        expected: [6, 9, 1.5, 4, 6, 1, 2, 3, 0.5],
      },
      {
        name: "an expression-bodied callback's expression runs once per row",
        source: `${THREE_MOVERS}    const seen: number[] = [];
    each(movers, (e) => seen.push(e.Position.x * 10));
    return seen;
}
`,
        expected: [30, 20, 10],
      },
      {
        name: "a body var is fresh on every row",
        source: `${THREE_MOVERS}    const seen: unknown[] = [];
    each(movers, (e) => {
        seen.push(typeof carried);
        var carried: number | undefined = e.Position.x;
        var unset: number | undefined;
        seen.push(unset ?? "fresh");
        unset = carried;
        var twice = e.Position.x;
        var twice = twice * 10;
        for (var k = 0; k < 2; k++) {}
        seen.push(twice, k);
    });
    return seen;
}
`,
        expected: [
          "undefined",
          "fresh",
          30,
          2,
          "undefined",
          "fresh",
          20,
          2,
          "undefined",
          "fresh",
          10,
          2,
        ],
      },
      {
        name: "a destructuring body var is fresh on every row, closures capturing that row's, nested and array patterns, rests, and defaults included",
        source: `${THREE_MOVERS}    const readers: (() => unknown)[] = [];
    const parts = (x: number): { a: number; b: number; p: { q?: number }; r: number[] } =>
        ({ a: x, b: x * 10, p: x === 2 ? { q: 7 } : {}, r: [x, 0] });
    each(movers, (e) => {
        var { a, b: c } = parts(e.Position.x);
        var { p: { q = e.Position.x + 100 }, r: [s, , t = 9] } = parts(e.Position.x);
        var [u = -1, ...more] = e.Position.x === 2 ? [] : [e.Position.x, 7, 8];
        var { a: first, ...others } = parts(e.Position.x);
        readers.push(() => [a, c, q, s, t, u, more.length, first, Object.keys(others).length]);
        var a = a * 2;
    });
    return readers.map((reader) => reader());
}
`,
        expected: [
          [6, 30, 103, 3, 9, 3, 2, 3, 3],
          [4, 20, 7, 2, 9, -1, 0, 2, 3],
          [2, 10, 101, 1, 9, 1, 2, 1, 3],
        ],
      },
      {
        name: "a body var sharing its name with a body function is the function's binding, as in the callback",
        source: `${THREE_MOVERS}    const seen: unknown[] = [];
    each(movers, (e) => {
        seen.push(typeof f, typeof g);
        const x = e.Position.x;
        // @ts-expect-error -- a var and a function sharing a name are one binding in a function body
        var f = (): number => x;
        // @ts-expect-error -- the function half of the binding f shares with the var above
        function f(): number {
            return -1;
        }
        // @ts-expect-error -- a var without an initializer leaves the binding it shares the function's
        var g: () => number;
        // @ts-expect-error -- the function half of the binding g shares with the var above
        function g(): number {
            return x * 10;
        }
        seen.push(f(), g());
        {
            // @ts-expect-error -- a var in a nested block joins the binding of the body's function f
            var f = (): number => x * 100;
        }
        seen.push(f());
    });
    return seen;
}
`,
        expected: [
          "function",
          "function",
          3,
          30,
          300,
          "function",
          "function",
          2,
          20,
          200,
          "function",
          "function",
          1,
          10,
          100,
        ],
      },
      {
        name: "user labels, break, and continue behave as written beside a return that continues the row",
        source: `${THREE_MOVERS}    const seen: string[] = [];
    each(movers, (e) => {
        row: for (let a = 0; a < 3; a++) {
            for (let b = 0; b < 3; b++) {
                if (b === 1) continue row;
                if (a === 2) break row;
                seen.push(e.Position.x + ":" + a + b);
            }
        }
        loop: {
            if (e.Position.x === 2) break loop;
            seen.push(e.Position.x + ":block");
        }
        for (let k = 0; k < 2; k++) {
            if (k === 0) continue;
            if (e.Position.x === 1) return;
            seen.push(e.Position.x + ":k" + k);
        }
    });
    return seen;
}
`,
        expected: [
          "3:00",
          "3:10",
          "3:block",
          "3:k1",
          "2:00",
          "2:10",
          "2:k1",
          "1:00",
          "1:10",
          "1:block",
        ],
      },
      {
        name: "a body label that an enclosing statement also declares keeps its break and continue on the body's statement",
        source: `${THREE_MOVERS}    const seen: string[] = [];
    outer: for (let pass = 0; pass < 2; pass++) {
        each(movers, (e) => {
            outer: for (let a = 0; a < 3; a++) {
                for (let b = 0; b < 3; b++) {
                    if (b === 1) continue outer;
                    if (a === 1) break outer;
                    seen.push(pass + ":" + e.Position.x + ":" + a + b);
                }
            }
            const nested = (): string => {
                outer: for (;;) break outer;
                return "nested";
            };
            seen.push(nested());
        });
        if (pass === 0) continue outer;
        break outer;
    }
    return seen;
}
`,
        expected: [
          "0:3:00",
          "nested",
          "0:2:00",
          "nested",
          "0:1:00",
          "nested",
          "1:3:00",
          "nested",
          "1:2:00",
          "nested",
          "1:1:00",
          "nested",
        ],
      },
    ])(
      "transplants the body as the runtime runs it when $name",
      async ({ source, expected }) => {
        const results = await project.runEveryMode(source);

        expect(results).toStrictEqual(everyMode(expected));
      },
      RUN_TIMEOUT_MS,
    );
  });
});
