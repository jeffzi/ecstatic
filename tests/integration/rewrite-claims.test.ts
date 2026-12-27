import { afterEach, describe, expect, it } from "vitest";

import { RULES, type Rule } from "../../src/plugin/optimizer/emit/catalog.js";
import { createProject, removeTempDirs } from "../unit/plugin/tsconfig-fixtures.js";
import { INPUT_FILE, SAMPLE_FIXTURE } from "./fixture-corpus.js";
import { catalogGaps, CLAIM_PREFIX, claimsIn, readClaims } from "./rewrite-claims.js";

describe("rewrite-applies comments", () => {
  const [first, second] = RULES;

  it("are read in line order, one rule each", () => {
    const content = `export const banana = 1;\n${CLAIM_PREFIX} ${first}\n  ${CLAIM_PREFIX} ${second}\n`;

    const claims = claimsIn(SAMPLE_FIXTURE, INPUT_FILE, content);

    expect(claims).toStrictEqual([
      { file: INPUT_FILE, line: 2, rule: first },
      { file: INPUT_FILE, line: 3, rule: second },
    ]);
  });

  it.each([
    { name: "a name outside the catalog", comment: `${CLAIM_PREFIX} banana` },
    { name: "two rules on one line", comment: `${CLAIM_PREFIX} ${first}, ${second}` },
    { name: "no colon", comment: `// rewrite-applies ${first}` },
    { name: "singular keyword", comment: `// rewrite-apply: ${first}` },
    { name: "after code on its line", comment: `export const kiwi = 2; ${CLAIM_PREFIX} ${first}` },
    { name: "in a block comment", comment: `/* rewrite-applies: ${first} */` },
  ])("reject $name, naming the fixture and line", ({ comment }) => {
    const content = `export const banana = 1;\n${comment}\n`;

    expect(() => claimsIn(SAMPLE_FIXTURE, INPUT_FILE, content)).toThrow(
      `fixture ${SAMPLE_FIXTURE}: ${INPUT_FILE}:2:`,
    );
  });
});

describe("readClaims", () => {
  afterEach(removeTempDirs);

  it("rejects a malformed claim in a companion file, naming that file and line", () => {
    const dir = createProject({
      [INPUT_FILE]: "export const banana = 1;\n",
      "storage.ts": `export const kiwi = 2;\n${CLAIM_PREFIX} banana\n`,
    });

    expect(() => readClaims(SAMPLE_FIXTURE, dir)).toThrow(
      `fixture ${SAMPLE_FIXTURE}: storage.ts:2:`,
    );
  });
});

describe("catalogGaps", () => {
  const [firstRule, secondRule] = RULES;
  const everyClaim = RULES.map((rule, i) => ({ file: INPUT_FILE, line: i + 1, rule }));
  const first = { file: INPUT_FILE, line: 1, rule: firstRule };
  const all: ReadonlySet<Rule> = new Set(RULES);

  it.each([
    {
      name: "a claim its fixture's rewrite does not apply is a gap and covers nothing",
      claimed: new Map([[SAMPLE_FIXTURE, [first]]]),
      applied: new Map([[SAMPLE_FIXTURE, new Set([secondRule])]]),
      expected: { gaps: [{ fixture: SAMPLE_FIXTURE, claim: first }], uncovered: [...RULES] },
    },
    {
      name: "a rule applied only by another fixture's rewrite does not bear the claim out",
      claimed: new Map([
        [SAMPLE_FIXTURE, [first]],
        ["each/banana", []],
      ]),
      applied: new Map([["each/banana", new Set([firstRule])]]),
      expected: { gaps: [{ fixture: SAMPLE_FIXTURE, claim: first }], uncovered: [...RULES] },
    },
    {
      name: "a rule no fixture claims is uncovered even when a rewrite applies it",
      claimed: new Map([[SAMPLE_FIXTURE, everyClaim.slice(1)]]),
      applied: new Map([[SAMPLE_FIXTURE, all]]),
      expected: { gaps: [], uncovered: [firstRule] },
    },
    {
      name: "every rule claimed and applied leaves no gap",
      claimed: new Map([[SAMPLE_FIXTURE, everyClaim]]),
      applied: new Map([[SAMPLE_FIXTURE, all]]),
      expected: { gaps: [], uncovered: [] },
    },
  ])("$name", ({ claimed, applied, expected }) => {
    const gaps = catalogGaps(claimed, applied);

    expect(gaps).toStrictEqual(expected);
  });
});
