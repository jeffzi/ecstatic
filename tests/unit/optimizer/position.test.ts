import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { nodePosition } from "../../../src/plugin/optimizer/position.js";
import type { Session } from "../../../src/plugin/optimizer/session.js";
import { identifiersNamed } from "./identifiers.js";
import { locate } from "./locate.js";
import { appTsconfig, closeProject, openProject, SPAWN_TIMEOUT_MS } from "./project.js";

const CASES = [
  {
    name: "after a line break",
    file: "case1.ts",
    source: "declare const s: any;\n\thas(s, s);\n",
  },
  {
    name: "on the first line of a file with a BOM",
    file: "case5.ts",
    source: '\uFEFFconst label = "é🚀"; has(s, s);\n',
  },
];

let root = "";
let session: Session;

beforeAll(async () => {
  const placeholders = Object.fromEntries(CASES.map(({ file }) => [`app/${file}`, "export {};\n"]));
  ({ root, session } = await openProject({ "tsconfig.json": appTsconfig(), ...placeholders }));
}, SPAWN_TIMEOUT_MS);

afterAll(() => closeProject(session));

describe("nodePosition", () => {
  it.each(CASES)(
    "gives the 1-based line and UTF-16 column of a call $name",
    async ({ source, file: name }) => {
      const file = join(root, "app", name);
      const view = await session.update({ [file]: source });
      const parsed = await view.sourceFile(file);
      const [callee] = identifiersNamed(parsed, "has");
      if (callee === undefined) throw new Error(`no call to has in ${file}`);

      const position = nodePosition(parsed, callee);

      expect(position).toStrictEqual(locate(file, source, "has(s, s)"));
    },
  );
});

describe("locate", () => {
  it("gives the position after a BOM", () => {
    const position = locate("main.ts", "\uFEFFa; has(s, s);", "has(s, s)");

    expect(position).toStrictEqual({ file: "main.ts", offset: 4, line: 1, column: 4 });
  });

  it("finds a later occurrence", () => {
    const position = locate("main.ts", "has(s, s);\nhas(s, s);\n", "has(s, s)", 1);

    expect(position).toStrictEqual({ file: "main.ts", offset: 11, line: 2, column: 1 });
  });

  it("throws naming the text when it occurs too few times", () => {
    const locating = () => locate("main.ts", "has(s, s);\n", "has(s, s)", 1);

    expect(locating).toThrow('"has(s, s)"');
  });
});
