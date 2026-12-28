import { readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, assert, describe, expect, it } from "vitest";

import { syncVersion } from "../scripts/sync-version.js";
import { VERSION } from "../src/ecstatic/index.js";
import { createProject, removeTempDirs, REPO_ROOT } from "./unit/plugin/tsconfig-fixtures.js";

const TS_VERSION_FILE = join("src", "ecstatic", "version.ts");
const PAST = new Date("2020-01-01T00:00:00Z");

afterEach(removeTempDirs);

/** Creates a temp project declaring `version`, with the src/ecstatic/ that syncVersion needs. */
function createVersionProject(version: string): string {
  return createProject({ "package.json": { version }, "src/ecstatic/index.ts": "" });
}

/** The text of the generated src/ecstatic/version.ts inside the project directory `dir`. */
function readVersionFile(dir: string): string {
  return readFileSync(join(dir, TS_VERSION_FILE), "utf-8");
}

/** The `version` declared by this repository's package.json. */
function readRepoVersion(): string {
  const manifest: unknown = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf-8"));
  assert(
    typeof manifest === "object" &&
      manifest !== null &&
      "version" in manifest &&
      typeof manifest.version === "string",
  );
  return manifest.version;
}

describe("VERSION", () => {
  it("equals the version in package.json", () => {
    expect(VERSION).toBe(readRepoVersion());
  });
});

describe("syncVersion", () => {
  it("leaves an up-to-date src/ecstatic/version.ts untouched, modification time included", () => {
    const dir = createVersionProject("2.0.0");
    syncVersion(dir);
    const versionFile = join(dir, TS_VERSION_FILE);
    utimesSync(versionFile, PAST, PAST);

    syncVersion(dir);

    expect(statSync(versionFile).mtime).toStrictEqual(PAST);
  });

  it("rewrites a stale src/ecstatic/version.ts with the version in package.json", () => {
    const dir = createVersionProject("1.0.0");
    syncVersion(dir);
    writeFileSync(join(dir, "package.json"), JSON.stringify({ version: "2.0.0" }));

    syncVersion(dir);

    expect(readVersionFile(dir)).toContain('export const VERSION: string = "2.0.0"');
  });
});
