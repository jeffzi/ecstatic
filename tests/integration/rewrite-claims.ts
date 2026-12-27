/**
 * The rewrite claims of the fixtures: the comments naming the rules of the rewrite catalog that a
 * fixture's rewrite applies, and their comparison with the rules it did apply.
 */

import { RULES, type Rule } from "../../src/plugin/optimizer/emit/catalog.js";
import { fixturePath, readFixtureFiles } from "./fixture-corpus.js";

/** Starts a rewrite claim: a comment saying the fixture's rewrite applies the rule it names. */
export const CLAIM_PREFIX = "// rewrite-applies:";

/**
 * A line that mentions a rewrite claim anywhere, near misses included, so a misspelled one, or one
 * that does not stand alone as a line comment, fails.
 */
const CLAIM_MARKER = /rewrite[-_ ]?(?:apply|applies)\b/iu;

/** The grammar of a rewrite claim: the name of one rule of the rewrite catalog. */
const CLAIM_COMMENT = /^\/\/ rewrite-applies: ([a-z-]+)$/u;

/** One rule a fixture's rewrite claim says its rewrite applies, with the file and line of the claim. */
export interface Claim {
  readonly file: string;
  readonly line: number;
  readonly rule: Rule;
}

/** A claim of a fixture whose rewrite does not apply the rule the claim names. */
export interface ClaimGap {
  readonly fixture: string;
  readonly claim: Claim;
}

const RULE_NAMES: ReadonlySet<string> = new Set(RULES);

/** Whether `name` names a rule of the rewrite catalog. */
function isRule(name: string): name is Rule {
  return RULE_NAMES.has(name);
}

/** Every rule the rewrite claims in `content`, the text of `file` in `fixture`, name, in line order. */
export function claimsIn(fixture: string, file: string, content: string): Claim[] {
  return content.split("\n").flatMap((text, i) => {
    const comment = text.trim();
    if (!CLAIM_MARKER.test(comment)) return [];
    const at = `fixture ${fixture}: ${file}:${i + 1}`;
    const name = CLAIM_COMMENT.exec(comment)?.[1];
    if (name === undefined) {
      throw new Error(`${at}: ${JSON.stringify(comment)} does not read "${CLAIM_PREFIX} <rule>"`);
    }
    if (!isRule(name)) {
      throw new Error(`${at}: ${name} names no rule of the rewrite catalog`);
    }
    return [{ file, line: i + 1, rule: name }];
  });
}

/** Every rule the rewrite claims in the `.ts` files of `fixture`, held in `dir`, name, in file then line order. */
export function readClaims(fixture: string, dir = fixturePath(fixture, "")): Claim[] {
  return readFixtureFiles(fixture, dir, claimsIn);
}

/**
 * Compares each fixture's rewrite claims with the rules its rewrite applied.
 *
 * @param claimed - The claims each fixture makes, keyed by fixture.
 * @param applied - The rules each fixture's rewrite applied, keyed by fixture.
 * @returns `gaps`, every claim whose fixture's rewrite does not apply its rule, in fixture then
 *   claim order; and `uncovered`, every catalog rule that no claim the rewrite bears out names.
 */
export function catalogGaps(
  claimed: ReadonlyMap<string, readonly Claim[]>,
  applied: ReadonlyMap<string, ReadonlySet<Rule>>,
): { gaps: ClaimGap[]; uncovered: Rule[] } {
  const covered = new Set<Rule>();
  const gaps: ClaimGap[] = [];
  for (const fixture of [...claimed.keys()].toSorted()) {
    for (const claim of claimed.get(fixture) ?? []) {
      if (applied.get(fixture)?.has(claim.rule) === true) {
        covered.add(claim.rule);
      } else {
        gaps.push({ fixture, claim });
      }
    }
  }
  return { gaps, uncovered: RULES.filter((rule) => !covered.has(rule)) };
}
