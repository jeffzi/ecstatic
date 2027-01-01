import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import type { Component, Storage } from "ecstatic";

import {
  bgArch,
  chainArch,
  soa10Arch,
  soa1Arch,
  soa2Arch,
  soa5Arch,
  spawnArch,
  tagArch,
  trackedArch,
} from "../../benchmarks/archetypes.js";
import type { SoAColumns } from "../../src/ecstatic/world.js";
import { ROW_LOOP } from "../unit/optimizer/printed.js";
import { REPO_ROOT, writeFixture } from "../unit/plugin/tsconfig-fixtures.js";

/** The nine archetypes of a frame world. */
export const FRAME_ARCHETYPES = [
  trackedArch,
  bgArch,
  spawnArch,
  tagArch,
  chainArch,
  soa1Arch,
  soa2Arch,
  soa5Arch,
  soa10Arch,
] as const;

/** The column of `component`'s `field` in `storage`. */
function fieldColumn(storage: Storage, component: Component, field: string): SoAColumns[string] {
  const column = storage.columns.get(component)?.[field];
  if (column === undefined) {
    throw new Error(`the storage has no column for field "${field}"`);
  }
  return column;
}

/**
 * `storage`'s live values of one field, read from its column.
 *
 * @param storage - Storage to read.
 * @param component - Component that declares the field.
 * @param field - Name of the field to read.
 * @returns The field's value in each live row, in row order.
 * @throws Error when `storage` has no column for `field` of `component`, so a misspelled name
 * fails instead of reading as an empty storage.
 */
export function liveValues(storage: Storage, component: Component, field: string): number[] {
  return Array.from(fieldColumn(storage, component, field), Number).slice(0, storage.n);
}

/**
 * Overwrites `storage`'s live values of one field, row by row.
 *
 * @param storage - Storage to write.
 * @param component - Component that declares the field.
 * @param field - Name of the field to write.
 * @param values - The value for each live row, in row order; must hold one per live row.
 * @throws Error when `storage` has no column for `field` of `component`, or `values` does not
 * hold exactly one value per live row.
 */
export function setLiveValues(
  storage: Storage,
  component: Component,
  field: string,
  values: readonly number[],
): void {
  const column = fieldColumn(storage, component, field);
  if (values.length !== storage.n) {
    throw new Error(`expected ${String(storage.n)} values, got ${String(values.length)}`);
  }
  values.forEach((value, row) => {
    column[row] = value;
  });
}

/** Narrows a value to a storage. */
export function isStorage(value: unknown): value is Storage {
  return typeof value === "object" && value !== null && "archetype" in value;
}

/** The tsconfig of the benchmark sources, which the plain and optimized compiles compile. */
export const BENCHMARK_CONFIG = join(REPO_ROOT, "benchmarks", "tsconfig.json");

/** Opening a session and compiling every benchmark source, on a slow CI runner. */
export const COMPILE_TIMEOUT_MS = 180_000;

/**
 * Finds the helper_call benchmark's `= advance(` call.
 *
 * @param text - The iteration benchmarks' source or their compiled output.
 * @returns The index at which the call's `=` starts.
 * @throws Error when `text` holds no such call.
 */
export function advanceCall(text: string): number {
  const call = /=\s*advance\(/u.exec(text);
  if (call === null) throw new Error("the iteration benchmarks hold no advance call");
  return call.index;
}

/** Every call of `each` with arguments, so a comment naming `each()` does not match. */
const EACH_CALLS = /\beach\((?!\))/gu;

/** How many `each` calls and row loops `text` holds. */
export function loopCounts(text: string): { eachCalls: number; rowLoops: number } {
  return {
    eachCalls: text.match(EACH_CALLS)?.length ?? 0,
    rowLoops: text.split(ROW_LOOP).length - 1,
  };
}

/**
 * A module whose `run()` calls `each()` once.
 *
 * @param callback - The callback expression of the call; it can name `movers` and `drifters`, two
 * storages that hold one row each.
 * @param storages - The storages expression of the call, which can name the same two storages;
 * `movers` alone by default.
 * @returns The module's source.
 */
export function moverSource(callback: string, storages = "movers"): string {
  return `
import { archetype, component, createWorld, each, register, spawn } from "ecstatic";

const Position = component("Position", { x: 0, y: 0 });
const Drift = component("Drift", { dx: 0 });
const Mover = archetype([Position]);
const Drifter = archetype([Position, Drift]);

export function run(): void {
  const world = createWorld();
  const movers = register(world, Mover);
  const drifters = register(world, Drifter);
  spawn(movers, { Position: { x: 1, y: 0 } });
  spawn(drifters, { Position: { x: 2, y: 0 }, Drift: { dx: 1 } });

  each(${storages}, ${callback});
}
`;
}

/** A source a compile refuses, the compile that refuses it, and what the failure's message holds. */
export interface CompileFailure {
  label: string;
  source: string;
  mode: "plain" | "optimized";
  diagnostic: string;
}

/** A callback the optimized compile rewrites into a row loop. */
export const MOVE = "(e) => { e.Position.x += 1; }";

/** A callback the optimizer reports, in place of rewriting its call. */
const GENERATOR = `function* (e) {
    e.Position.x += 1;
  }`;

/**
 * A callback holding an `each` that becomes a row loop, for which the optimizer keeps the outer
 * call without reporting it.
 */
const HOLDS_COMPILED_EACH = `() => {
    each(drifters, ${MOVE});
  }`;

/** Where a diagnostic places the each call of a `moverSource` module. */
const EACH_CALL_POSITION = "main.ts:16:3: ";

/**
 * The sources a compile refuses: a TypeScript error; a diagnostic the optimized compile's strict
 * mode makes an error; and an each call that the optimizer keeps without reporting it, over one
 * storage and over a list of storages.
 */
export const COMPILE_FAILURES: readonly CompileFailure[] = [
  {
    label: "a TypeScript error",
    source: `${moverSource(MOVE)}\nexport const label: string = 5;\n`,
    mode: "plain",
    diagnostic: "TS2322",
  },
  {
    label: "a strict optimizer diagnostic",
    source: moverSource(GENERATOR),
    mode: "optimized",
    diagnostic: "the callback is a generator function",
  },
  {
    label: "an each call over one storage that holds a compiled each call",
    source: moverSource(HOLDS_COMPILED_EACH),
    mode: "optimized",
    diagnostic: EACH_CALL_POSITION,
  },
  {
    label: "an each call over a list of storages that holds a compiled each call",
    source: moverSource(HOLDS_COMPILED_EACH, "[movers, drifters]"),
    mode: "optimized",
    diagnostic: EACH_CALL_POSITION,
  },
];

const benchmarkProjects: string[] = [];

/**
 * Creates an empty directory in the repository's `node_modules/.cache`, from which the benchmark
 * tsconfig's `types` and `paths` resolve as they do from `benchmarks/`.
 *
 * @returns The directory; `removeBenchmarkProjects` deletes it.
 * @throws Error when the directory cannot be created.
 */
function benchmarkProjectDir(): string {
  const cache = join(REPO_ROOT, "node_modules", ".cache");
  mkdirSync(cache, { recursive: true });
  const dir = mkdtempSync(join(cache, "ecstatic-bench-"));
  benchmarkProjects.push(dir);
  return dir;
}

/**
 * Creates a project holding `source` as `main.ts`, compiled with `BENCHMARK_CONFIG` itself.
 *
 * @param source - Contents of the project's only source file.
 * @returns The path of the project's tsconfig; `removeBenchmarkProjects` deletes the project.
 * @throws Error when the project's files cannot be written.
 */
export function benchmarkConfigProject(source: string): string {
  const dir = benchmarkProjectDir();
  writeFixture(join(dir, "tsconfig.json"), { extends: BENCHMARK_CONFIG, include: ["main.ts"] });
  writeFixture(join(dir, "main.ts"), source);
  return join(dir, "tsconfig.json");
}

/** Removes every project `benchmarkConfigProject` made. */
export function removeBenchmarkProjects(): void {
  for (const dir of benchmarkProjects.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
}
