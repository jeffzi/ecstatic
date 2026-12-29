import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  type BoundaryChecker,
  OPTIMIZER_RULES,
  openBoundaryChecker,
  writeModules,
} from "./boundary.js";
import { removeProjects, SPAWN_TIMEOUT_MS } from "./project.js";

const OPTIMIZER_DIR = fileURLToPath(new URL("../../../src/plugin/optimizer/", import.meta.url));

let boundaries: BoundaryChecker;

beforeAll(() => {
  boundaries = openBoundaryChecker();
}, SPAWN_TIMEOUT_MS);

afterAll(() => {
  boundaries.close();
  removeProjects();
});

describe("optimizer boundaries", () => {
  it("finds no violation in the optimizer sources", () => {
    const violations = boundaries.checkDirectory(OPTIMIZER_DIR, OPTIMIZER_RULES);

    expect(violations).toStrictEqual([]);
  });

  it("reports each rule a module breaks, in subdirectories too", () => {
    const dir = writeModules({
      "compiler.ts":
        'export type { Checker } from "typescript/async";\nexport type { Node } from "typescript/ast";\n',
      "facts.ts": 'import type { Node } from "typescript/ast";\n',
      "plan.ts": "export {};\n",
      "syntax.ts": 'import type { Rule } from "./emit/catalog.js";\n',
      "analysis/types.ts": [
        'import type { API } from "typescript/sync";',
        'import type { Checker, Node } from "../compiler.js";',
        "export const typeOf = (c: Checker, n: Node) => c.getTypeAtLocation(n);",
        "export const files = (s) => s.program.files;",
      ].join("\n"),
      "emit/print.ts": 'import type { typeOf } from "../analysis/types.js";\n',
    });

    const violations = boundaries.checkDirectory(dir, OPTIMIZER_RULES);

    expect(violations.map((violation) => violation.split(": ", 1)[0])).toStrictEqual([
      "fold.ts is missing",
      "analysis/types.ts:1 imports typescript/sync",
      "analysis/types.ts:3 calls getTypeAtLocation",
      "analysis/types.ts:4 reads program",
      "facts.ts:1 imports typescript/ast",
      "emit/print.ts:1 imports ../analysis/types.js",
      "syntax.ts:1 imports ./emit/catalog.js",
    ]);
  });
});
