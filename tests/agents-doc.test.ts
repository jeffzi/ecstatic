import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, it } from "vitest";

import { REPO_ROOT } from "./unit/plugin/tsconfig-fixtures.js";

const AGENTS = readFileSync(join(REPO_ROOT, "AGENTS.md"), "utf8");

/** Repository paths quoted in the doc; globs are patterns, not paths. */
const QUOTED_PATHS = [
  ...AGENTS.matchAll(/`((?:src|tests|docs|benchmarks|examples|scripts)\/[^`*\s]*)`/gu),
].map(([, path]) => path ?? "");

it("AGENTS.md quotes only repository paths that exist", () => {
  const stale = QUOTED_PATHS.filter((path) => !existsSync(join(REPO_ROOT, path)));

  expect(QUOTED_PATHS).not.toHaveLength(0);
  expect(stale).toStrictEqual([]);
});
