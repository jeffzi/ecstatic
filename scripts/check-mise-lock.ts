import { readFileSync } from "node:fs";

import { parse } from "smol-toml";

const CONFIG = "mise.toml";
const LOCKFILE = "mise.lock";

function isTable(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): boolean {
  return typeof value === "string" && value.length > 0;
}

function readTools(file: string, text: string): Record<string, unknown> {
  const tools: unknown = parse(text)["tools"];
  if (!isTable(tools)) {
    throw new Error(`${file} has no tools table`);
  }
  return tools;
}

function isLocked(asset: unknown): boolean {
  return isTable(asset) && isNonEmptyString(asset["url"]) && isNonEmptyString(asset["checksum"]);
}

interface LockedEntry {
  version: string;
  table: Record<string, unknown>;
}

function readEntries(tool: string, entries: unknown): LockedEntry[] {
  if (!Array.isArray(entries) || !entries.every(isTable)) {
    throw new Error(`${LOCKFILE}: tools."${tool}" must be an array of tables`);
  }
  return entries.map((table) => {
    const version = table["version"];
    if (typeof version !== "string") {
      throw new Error(`${LOCKFILE}: an entry of tools."${tool}" has no string version`);
    }
    return { version, table };
  });
}

function hasUvLock(uv: unknown): boolean {
  return isTable(uv) && isNonEmptyString(uv["digest"]);
}

/** Matches a pypi backend that installs from GitHub: `pypi:owner/repo` or its git URL form. */
const GITHUB_SOURCE = /^pypi:(?:git\+https:\/\/github\.com\/|[^/:]+\/[^/:]+$)/u;

function entryGaps(
  tool: string,
  { version, table }: LockedEntry,
  platforms: readonly string[],
): string[] {
  const backend = table["backend"];
  if (typeof backend === "string" && backend.startsWith("pypi:")) {
    return GITHUB_SOURCE.test(backend) || hasUvLock(table["uv"])
      ? []
      : [`${tool}@${version} without a uv lockfile`];
  }
  return platforms
    .filter((platform) => !isLocked(table[`platforms.${platform}`]))
    .map((platform) => `${tool}@${version} on ${platform}`);
}

/**
 * Fail when `mise.lock` holds an entry that `mise install --locked` could not verify, or has no
 * entry for a tool `mise.toml` declares.
 *
 * A tool from a release download needs a url and a checksum on every given platform. A tool
 * from the pypi backend has no per-platform download: uv installs it from the lockfile its entry's
 * `uv` table records, so it needs that table's `digest` instead. A pypi tool installed from GitHub
 * is exempt: mise records no uv lockfile for it, so only its version is pinned.
 *
 * @param text - Contents of `mise.lock`.
 * @param platforms - Platforms to check, named as `mise lock --platform` takes them.
 * @param config - Contents of `mise.toml`.
 * @throws Error when `platforms` is empty or holds an empty name.
 * @throws Error naming each gap as `tool@version on platform` or `tool@version without a uv
 * lockfile`, in lockfile order, then as `tool without a lock entry`, in `mise.toml` order; or
 * naming the malformed part.
 */
export function checkMiseLock(text: string, platforms: readonly string[], config: string): void {
  if (platforms.length === 0 || platforms.includes("")) {
    throw new Error(
      `name each platform to check in ${LOCKFILE}, got ${JSON.stringify(platforms.join(","))}`,
    );
  }

  const gaps: string[] = [];
  const lockedTools = new Set<string>();
  for (const [tool, entries] of Object.entries(readTools(LOCKFILE, text))) {
    for (const entry of readEntries(tool, entries)) {
      lockedTools.add(tool);
      gaps.push(...entryGaps(tool, entry, platforms));
    }
  }
  for (const tool of Object.keys(readTools(CONFIG, config))) {
    if (!lockedTools.has(tool)) {
      gaps.push(`${tool} without a lock entry`);
    }
  }

  if (gaps.length > 0) {
    throw new Error(`${LOCKFILE} cannot verify ${gaps.join(", ")}`);
  }
}

if (import.meta.main) {
  const platforms = process.argv.slice(2).flatMap((argument) => argument.split(","));
  checkMiseLock(readFileSync(LOCKFILE, "utf8"), platforms, readFileSync(CONFIG, "utf8"));
}
