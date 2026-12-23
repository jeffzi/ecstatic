import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterEach, assert, describe, expect, it } from "vitest";

import { syncVersion } from "../../scripts/sync-version.js";
import { VERSION } from "../../src/ecstatic/index.js";

const TS_VERSION_FILE = join("src", "ecstatic", "version.ts");
const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SUBPROCESS_TIMEOUT_MS = 60_000;
const PAST = new Date("2020-01-01T00:00:00Z");

/** Creates a temp project directory holding a package.json with `version` and an empty src/ecstatic/, and returns its path. */
function createProject(version: string): string {
  const dir = join(
    tmpdir(),
    `ecstatic-version-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  mkdirSync(join(dir, "src", "ecstatic"), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ version }));
  return dir;
}

/** The text of the generated src/ecstatic/version.ts inside the project directory `dir`. */
function readVersionFile(dir: string): string {
  return readFileSync(join(dir, TS_VERSION_FILE), "utf-8");
}

/** Registers an afterEach hook that removes every directory pushed onto the returned list. */
function trackTempDirs(): string[] {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  return dirs;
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
  const dirs = trackTempDirs();

  it("writes src/ecstatic/version.ts as a generated module exporting VERSION", () => {
    const dir = createProject("1.2.3");
    dirs.push(dir);
    syncVersion(dir);
    const content = readVersionFile(dir);

    expect(content).toMatch(/^\/\/ .*scripts\/sync-version\.ts/);
    expect(content).toContain('export const VERSION: string = "1.2.3"');
  });

  it("leaves an up-to-date src/ecstatic/version.ts untouched, modification time included", () => {
    const dir = createProject("2.0.0");
    dirs.push(dir);
    syncVersion(dir);
    const versionFile = join(dir, TS_VERSION_FILE);
    utimesSync(versionFile, PAST, PAST);

    syncVersion(dir);

    expect(statSync(versionFile).mtime).toStrictEqual(PAST);
  });

  it("rewrites a stale src/ecstatic/version.ts with the version in package.json", () => {
    const dir = createProject("1.0.0");
    dirs.push(dir);
    syncVersion(dir);
    writeFileSync(join(dir, "package.json"), JSON.stringify({ version: "2.0.0" }));

    syncVersion(dir);

    expect(readVersionFile(dir)).toContain('export const VERSION: string = "2.0.0"');
  });
});

describe("isEntryScript", () => {
  const dirs = trackTempDirs();

  it(
    "counts only the script started through a symlinked directory as the entry",
    () => {
      const dir = mkdtempSync(join(tmpdir(), "ecstatic-entry-"));
      dirs.push(dir);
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
