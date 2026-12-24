import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, assert, describe, expect, it } from "vitest";

import { syncVersion } from "../../scripts/sync-version.js";
import { VERSION } from "../../src/ecstatic/index.js";
import { createProject, removeTempDirs, REPO_ROOT } from "./plugin/tsconfig-fixtures.js";

const TS_VERSION_FILE = join("src", "ecstatic", "version.ts");
const SUBPROCESS_TIMEOUT_MS = 60_000;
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

  it("is a semver string", () => {
    expect(VERSION).toMatch(/^\d+\.\d+\.\d+/);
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

describe("isEntryScript", () => {
  it(
    "counts only the script started through a symlinked directory as the entry",
    () => {
      const dir = createProject({});
      const real = join(dir, "real");
      const linked = join(dir, "linked");
      mkdirSync(real);
      symlinkSync(real, linked, "dir");
      const entryUrl = pathToFileURL(join(REPO_ROOT, "scripts", "entry.ts")).href;
      writeFileSync(
        join(real, "imported.ts"),
        `import { isEntryScript } from ${JSON.stringify(entryUrl)};\nexport const importedIsEntry = isEntryScript(import.meta.url);\n`,
      );
      writeFileSync(
        join(real, "main.ts"),
        `import { isEntryScript } from ${JSON.stringify(entryUrl)};\nimport { importedIsEntry } from "./imported.ts";\nconsole.log(JSON.stringify({ main: isEntryScript(import.meta.url), imported: importedIsEntry }));\n`,
      );

      const result = spawnSync(
        join(REPO_ROOT, "node_modules", ".bin", "tsx"),
        [join(linked, "main.ts")],
        {
          cwd: dir,
          encoding: "utf8",
          shell: process.platform === "win32",
        },
      );

      expect({ stdout: result.stdout, stderr: result.stderr }).toStrictEqual({
        stdout: `${JSON.stringify({ main: true, imported: false })}\n`,
        stderr: "",
      });
    },
    SUBPROCESS_TIMEOUT_MS,
  );
});
