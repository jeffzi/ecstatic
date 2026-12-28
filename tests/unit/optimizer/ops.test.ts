import type { FunctionDeclaration, Node } from "typescript/ast";
import { isFunctionDeclaration } from "typescript/ast/is";
import { type Checker, type Symbol as CheckerSymbol, SymbolFlags } from "typescript/async";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { iterates, matchesArgCount, type Op, OPS } from "../../../src/plugin/optimizer/facts.js";
import type { ProjectView, Session } from "../../../src/plugin/optimizer/session.js";
import {
  closeProject,
  openProject,
  projectPath,
  runtimeProject,
  SPAWN_TIMEOUT_MS,
} from "./project.js";

/**
 * The highest argument count the overload checks probe. It must be at least the largest parameter
 * count of any `each` or `query` overload: {@link overloadArgCounts} fails when an overload exceeds
 * it.
 */
const MAX_PROBED_ARG_COUNT = 6;

let root = "";
let session: Session;
let view: ProjectView;

beforeAll(async () => {
  ({ root, session, view } = await openProject(runtimeProject()));
}, SPAWN_TIMEOUT_MS);

afterAll(() => closeProject(session));

/** The symbol `symbol` names: its alias target when it is an alias, else itself. */
async function aliasTarget(checker: Checker, symbol: CheckerSymbol): Promise<CheckerSymbol> {
  return (symbol.flags & SymbolFlags.Alias) === 0 ? symbol : checker.getAliasedSymbol(symbol);
}

/** The runtime index's exports, each paired with the symbol it names. */
async function indexExports(): Promise<
  { readonly name: string; readonly target: CheckerSymbol }[]
> {
  const { checker } = view;
  const index = await checker.getSymbolOfSourceFile(projectPath(root, "src/ecstatic/index.ts"));
  if (index === undefined) throw new Error("the runtime index has no module symbol");
  const exported = await checker.getExportsOfModule(index);
  const targets = await Promise.all(exported.map(async (symbol) => aliasTarget(checker, symbol)));
  return exported.map((symbol, i) => ({ name: symbol.name, target: targets[i] ?? symbol }));
}

/** The names of the functions the runtime index exports, sorted. */
async function indexFunctionExports(): Promise<string[]> {
  const exported = await indexExports();
  return exported
    .filter(({ target }) => (target.flags & SymbolFlags.Function) !== 0)
    .map(({ name }) => name)
    .toSorted();
}

/**
 * Reads the argument counts the overloads accept. An overload accepts every count from its required
 * parameters to all of them. The one declaration with a body is the implementation, whose parameters
 * are not read.
 *
 * @param declarations - The declarations of one function: its overloads and its implementation.
 * @returns The argument counts the overloads accept, sorted.
 * @throws Error for a declaration that is not a function, a rest parameter, an overload with more
 *   than {@link MAX_PROBED_ARG_COUNT} parameters, no overload, or more than one body.
 */
function overloadArgCounts(declarations: readonly Node[]): number[] {
  const counts = new Set<number>();
  let bodies = 0;
  for (const declaration of declarations) {
    if (!isFunctionDeclaration(declaration)) {
      throw new Error(`declaration at ${declaration.pos} is not a function declaration`);
    }
    if (declaration.body !== undefined) {
      bodies++;
      continue;
    }
    const { required, total } = parameterArity(declaration);
    if (total > MAX_PROBED_ARG_COUNT) {
      throw new Error(`an overload takes ${total} parameters; raise MAX_PROBED_ARG_COUNT`);
    }
    for (let count = required; count <= total; count++) counts.add(count);
  }
  if (counts.size === 0 || bodies > 1) {
    throw new Error(`found ${counts.size} overload counts and ${bodies} bodies`);
  }
  return [...counts].toSorted((a, b) => a - b);
}

/** The required and total argument counts of the overload `declaration`. */
function parameterArity(declaration: FunctionDeclaration): { required: number; total: number } {
  let required = 0;
  let total = 0;
  for (const param of declaration.parameters) {
    if (param.dotDotDotToken !== undefined) {
      throw new Error("a rest parameter has no fixed arity");
    }
    total++;
    if (param.questionToken === undefined) required++;
  }
  return { required, total };
}

/** The argument counts the overloads of the function `name` the runtime index exports accept. */
async function declaredArgCounts(name: string): Promise<number[]> {
  const exported = await indexExports();
  const found = exported.find((entry) => entry.name === name);
  if (found === undefined) throw new Error(`the runtime index exports no ${name}`);
  const declarations = await Promise.all(
    found.target.declarations.map(async (handle) => handle.resolve()),
  );
  return overloadArgCounts(declarations.filter((node) => node !== undefined));
}

/** The counts up to {@link MAX_PROBED_ARG_COUNT} that `op` accepts. */
function acceptedArgCounts(op: Op): number[] {
  return Array.from({ length: MAX_PROBED_ARG_COUNT + 1 }, (_, count) => count).filter((count) =>
    matchesArgCount(op, count),
  );
}

describe("OPS", () => {
  it("names every function the runtime index exports", async () => {
    const exported = await indexFunctionExports();

    expect([...OPS].toSorted()).toStrictEqual(exported);
  });
});

describe("iterates", () => {
  it.each<{ op: Op; expected: boolean }>([
    { op: "each", expected: true },
    { op: "query", expected: true },
    { op: "querySources", expected: false },
  ])("is $expected for $op", ({ op, expected }) => {
    const actual = iterates(op);

    expect(actual).toBe(expected);
  });
});

describe("matchesArgCount", () => {
  it.each(OPS.filter((op) => iterates(op)))(
    "accepts the counts the overloads of %s declare",
    async (op) => {
      const declared = await declaredArgCounts(op);

      const accepted = acceptedArgCounts(op);

      expect(accepted).toStrictEqual(declared);
    },
  );

  it("is false for an op that does not iterate", () => {
    const matches = matchesArgCount("querySources", 3);

    expect(matches).toBe(false);
  });
});
