import { execFileSync } from "node:child_process";
import { cpSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { normalizePath } from "vite";
import { afterAll, assert, beforeAll, describe, expect, it, onTestFinished } from "vitest";

import type createPlugin from "../../../src/plugin/vite.js";
import { buildProjects } from "../../build-projects.js";
import { packageBin } from "../../package-bin.js";
import { SPAWN_TIMEOUT_MS } from "../optimizer/project.js";
import { createProject, REPO_ROOT, removeTempDirs } from "./tsconfig-fixtures.js";
import { startPlugin } from "./vite-host.js";

const BUILD_TIMEOUT_MS = 120_000;
const TSC = packageBin("typescript", "tsc");
/** What the build and `npm pack` read beside the build's projects, copied so neither touches the repository's own tree. */
const COPIED_SOURCES = ["package.json", ".gitignore", "tsconfig.json", "src"];
/** The packed tarball declares these as optional peers and does not bundle them, so the consumer project links them from the repository's node_modules. */
const CONSUMER_PEERS = ["typescript", "vite"];
const CONSUMER_FILE = "app/main.ts";
/** A `DEBUG` initializer only the installed package's `src/ecstatic/debug.ts` carries, so a copy taken from any other `debug.ts` shows. */
const INSTALLED_DEBUG_INITIALIZER = 'typeof NDEBUG === "undefined" || NDEBUG !== true';
/** An eligible `each` call over the installed package. */
const CONSUMER_SOURCE = `import { archetype, component, each, type Storage } from "ecstatic";

const Spot = component("Spot", { x: 0 });
const Marker = archetype([Spot]);
declare const markers: Storage<typeof Marker>;

each(markers, (e) => {
    e.Spot.x += 1;
});
`;
const CONSUMER_TSCONFIG = {
  compilerOptions: {
    strict: true,
    target: "es2024",
    lib: ["es2024"],
    module: "nodenext",
    noEmit: true,
    skipLibCheck: true,
    types: [],
  },
  include: ["app"],
};

/** Narrows a parsed JSON value to a plain object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** This repository's parsed package.json. */
function readManifest(): Record<string, unknown> {
  const manifest: unknown = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8"));
  assert(isRecord(manifest));
  return manifest;
}

/** The entry `name` of the manifest's object field `field`. */
function manifestEntry(field: string, name: string): unknown {
  const entries = readManifest()[field];
  assert(isRecord(entries));
  return entries[name];
}

/** Narrows a parsed `npm pack --json` result to its first tarball's file paths. */
function packedPaths(output: string): string[] {
  const parsed: unknown = JSON.parse(output);
  assert(Array.isArray(parsed));
  const [tarball]: unknown[] = parsed;
  assert(isRecord(tarball));
  const files = tarball["files"];
  assert(Array.isArray(files));
  return files.map((file: unknown) => {
    assert(isRecord(file));
    const path = file["path"];
    assert(typeof path === "string");
    return path;
  });
}

/** The gate of the first shape guard in `text`, inside its parentheses, or undefined when there is none. */
function guardGate(text: string): string | undefined {
  return /^\s*\((.+)\) && [\w$]+\.assertShape\(/mu.exec(text)?.[1];
}

/** The text of the code a transform returned, or the empty string when it returned none. */
function transformedCode(result: unknown): string {
  return isRecord(result) && typeof result["code"] === "string" ? result["code"] : "";
}

/** Whether a loaded module's default export is the plugin factory the built `ecstatic/vite` entry declares. */
function isPluginFactory(value: unknown): value is typeof createPlugin {
  return typeof value === "function";
}

describe("package manifest", () => {
  it("declares the typescript it develops against as its peer", () => {
    const peer = manifestEntry("peerDependencies", "typescript");
    const dev = manifestEntry("devDependencies", "typescript");

    expect(peer).toBe(dev);
  });
});

describe("built package", () => {
  let buildDir = "";
  let packed: string[] = [];
  let consumer = "";

  beforeAll(() => {
    buildDir = createProject({});
    const projects = buildProjects();
    for (const source of [...COPIED_SOURCES, ...projects]) {
      cpSync(join(REPO_ROOT, source), join(buildDir, source), { recursive: true });
    }
    symlinkSync(join(REPO_ROOT, "node_modules"), join(buildDir, "node_modules"), "junction");
    for (const project of projects) {
      execFileSync(process.execPath, [TSC, "-p", project], { cwd: buildDir, stdio: "pipe" });
    }
    const output = execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
      cwd: buildDir,
      encoding: "utf8",
      shell: process.platform === "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });
    packed = packedPaths(output);

    consumer = createProject({
      "package.json": { name: "consumer", type: "module", private: true },
      "tsconfig.json": CONSUMER_TSCONFIG,
      [CONSUMER_FILE]: CONSUMER_SOURCE,
    });
    const installed = join(consumer, "node_modules", "ecstatic");
    for (const path of packed) {
      cpSync(join(buildDir, path), join(installed, path));
    }
    const installedDebug = join(installed, "src", "ecstatic", "debug.ts");
    writeFileSync(
      installedDebug,
      readFileSync(installedDebug, "utf8").replace(
        /^export const DEBUG = .+;$/mu,
        `export const DEBUG = ${INSTALLED_DEBUG_INITIALIZER};`,
      ),
    );
    for (const peer of CONSUMER_PEERS) {
      symlinkSync(
        join(REPO_ROOT, "node_modules", peer),
        join(consumer, "node_modules", peer),
        "junction",
      );
    }
  }, BUILD_TIMEOUT_MS);

  afterAll(removeTempDirs);

  it(
    "rewrites an inline each through the packed plugin, gating its guard with the packed runtime's DEBUG initializer",
    async () => {
      const entry = createRequire(join(consumer, "package.json")).resolve("ecstatic/vite");
      const module: unknown = await import(pathToFileURL(entry).href);
      assert(isRecord(module) && isPluginFactory(module["default"]));
      const host = await startPlugin(consumer, module["default"]());
      onTestFinished(() => host.close());

      const code = transformedCode(
        await host.transform(CONSUMER_SOURCE, normalizePath(join(consumer, CONSUMER_FILE))),
      );

      expect(guardGate(code)).toBe(INSTALLED_DEBUG_INITIALIZER);
    },
    SPAWN_TIMEOUT_MS,
  );
});
