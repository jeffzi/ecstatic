import { type Expression, type Node, type Statement, SyntaxKind } from "typescript/ast";
import {
  isExpressionStatement,
  isNonNullExpression,
  isParenthesizedExpression,
  isVariableStatement,
} from "typescript/ast/is";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { ProjectView, Session } from "../../../src/plugin/optimizer/session.js";
import {
  boundNames,
  isArgumentsRead,
  isReference,
  outermostParens,
  skipWrappers,
} from "../../../src/plugin/optimizer/syntax.js";
import { identifiersNamed } from "./identifiers.js";
import {
  appTsconfig,
  caseFile,
  caseFiles,
  closeProject,
  openProject,
  projectPath,
  SPAWN_TIMEOUT_MS,
} from "./project.js";

const SKIP_CASES = [
  { name: "keeps a bare expression", source: "x;", expected: SyntaxKind.Identifier },
  {
    name: "strips parentheses and non-null assertions",
    source: "((x)!)!;",
    expected: SyntaxKind.Identifier,
  },
  { name: "stops at a type assertion", source: "(x as T);", expected: SyntaxKind.AsExpression },
];

const PARENS_CASES = [
  { name: "nested parentheses return the outermost", source: "((x));", from: 2, expected: 0 },
  { name: "a non-null assertion stops the walk", source: "(x!);", from: 2, expected: 2 },
];

const BOUND_CASES = [
  {
    name: "nested patterns",
    source: "const {a, b: [c, d = 1], ...e} = v;",
    expected: ["a", "c", "d", "e"],
  },
  { name: "an array elision", source: "const [a, , b] = v;", expected: ["a", "b"] },
];

const REFERENCE_CASES = [
  {
    name: "a label declaration",
    source: "foo: for (;;) break foo;",
    text: "foo",
    nth: 0,
    expected: false,
  },
  {
    name: "a break label",
    source: "foo: for (;;) break foo;",
    text: "foo",
    nth: 1,
    expected: false,
  },
  {
    name: "a class extends clause",
    source: "class C extends Base {}",
    text: "Base",
    nth: 0,
    expected: true,
  },
  {
    name: "the namespace of a class extends clause",
    source: "class C extends ns.Base {}",
    text: "ns",
    nth: 0,
    expected: true,
  },
  {
    name: "an interface extends clause",
    source: "interface I extends Base {}",
    text: "Base",
    nth: 0,
    expected: false,
  },
  {
    name: "an implements clause",
    source: "class C implements Base {}",
    text: "Base",
    nth: 0,
    expected: false,
  },
  { name: "a type annotation", source: "let v: Base;", text: "Base", nth: 0, expected: false },
  {
    name: "the name of a meta-property",
    source: "function f() { new.target; }",
    text: "target",
    nth: 0,
    expected: false,
  },
];

const ARGUMENTS_READ_CASES = [
  { name: "a plain read", source: "f(arguments);", expected: true },
  { name: "a shorthand property", source: "({ arguments });", expected: true },
  { name: "a binding element's default", source: "const { a = arguments } = v;", expected: true },
  { name: "a property access name", source: "x.arguments;", expected: false },
  { name: "a property assignment name", source: "({ arguments: 1 });", expected: false },
  { name: "an object method name", source: "({ arguments() {} });", expected: false },
  { name: "a getter name", source: "({ get arguments() { return 1; } });", expected: false },
  { name: "a setter name", source: "({ set arguments(value: number) {} });", expected: false },
  { name: "a class field name", source: "class C { arguments = 1; }", expected: false },
  { name: "an enum member name", source: "enum E { arguments }", expected: false },
  {
    name: "the property a binding element reads",
    source: "const { arguments: a } = v;",
    expected: false,
  },
];

const SOURCES = [
  ...SKIP_CASES,
  ...PARENS_CASES,
  ...BOUND_CASES,
  ...REFERENCE_CASES,
  ...ARGUMENTS_READ_CASES,
].map(({ source }) => source);

const CASE_STEM = "app/case";

/** A file with JSX, which a `.ts` case file cannot hold. */
const JSX_FILE = "app/attribute.tsx";

let root = "";
let session: Session;
let view: ProjectView;

beforeAll(async () => {
  ({ root, session, view } = await openProject({
    "tsconfig.json": appTsconfig({ jsx: "preserve" }),
    ...caseFiles(CASE_STEM, SOURCES),
    [JSX_FILE]: "<Row arguments={1} />;",
  }));
}, SPAWN_TIMEOUT_MS);

afterAll(() => closeProject(session));

/** The first statement of the case file holding `source`. */
async function firstStatement(source: string): Promise<Statement> {
  const file = await view.sourceFile(
    projectPath(root, caseFile(CASE_STEM, SOURCES.indexOf(source))),
  );
  const [statement] = file.statements;
  if (statement === undefined) throw new Error(`${source} holds no statement`);
  return statement;
}

/** The expression of the expression statement `source`. */
async function expressionOf(source: string): Promise<Expression> {
  const statement = await firstStatement(source);
  if (!isExpressionStatement(statement)) throw new Error(`${source} is not an expression`);
  return statement.expression;
}

/** The node `depth` parenthesized or non-null levels inside `expr`. */
function descend(expr: Node, depth: number): Node {
  let node = expr;
  for (let level = 0; level < depth; level++) {
    if (!isParenthesizedExpression(node) && !isNonNullExpression(node)) {
      throw new Error(`no wrapper at depth ${level}`);
    }
    node = node.expression;
  }
  return node;
}

describe("skipWrappers", () => {
  it.each(SKIP_CASES)("$name", async ({ source, expected }) => {
    const expr = await expressionOf(source);

    const inner = skipWrappers(expr);

    expect(inner.kind).toBe(expected);
  });
});

describe("outermostParens", () => {
  it.each(PARENS_CASES)("$name", async ({ source, from, expected }) => {
    const expr = await expressionOf(source);

    const outermost = outermostParens(descend(expr, from));

    expect(outermost).toBe(descend(expr, expected));
  });
});

describe("boundNames", () => {
  it.each(BOUND_CASES)("lists the names bound by $name", async ({ source, expected }) => {
    const statement = await firstStatement(source);
    if (!isVariableStatement(statement)) throw new Error(`${source} is not a declaration`);
    const declaration = statement.declarationList.declarations[0];
    if (declaration === undefined) throw new Error(`${source} declares nothing`);

    const names = boundNames(declaration.name);

    expect(names).toStrictEqual(expected);
  });
});

describe("isReference", () => {
  it.each(REFERENCE_CASES)(
    "answers $expected for $name",
    async ({ source, text, nth, expected }) => {
      const statement = await firstStatement(source);
      const id = identifiersNamed(statement, text)[nth];
      if (id === undefined) throw new Error(`${source} names ${text} fewer than ${nth + 1} times`);

      const reference = isReference(id);

      expect(reference).toBe(expected);
    },
  );
});

describe("isArgumentsRead", () => {
  it.each(ARGUMENTS_READ_CASES)("answers $expected for $name", async ({ source, expected }) => {
    const statement = await firstStatement(source);
    const [id] = identifiersNamed(statement, "arguments");
    if (id === undefined) throw new Error(`${source} names arguments nowhere`);

    const read = isArgumentsRead(id);

    expect(read).toBe(expected);
  });

  it("answers false for a JSX attribute name", async () => {
    const file = await view.sourceFile(projectPath(root, JSX_FILE));
    const [id] = identifiersNamed(file, "arguments");
    if (id === undefined) throw new Error(`${JSX_FILE} names arguments nowhere`);

    const read = isArgumentsRead(id);

    expect(read).toBe(false);
  });
});
