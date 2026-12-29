import { spawnMany, type Storage, type World } from "ecstatic";
import { describe, expect, it } from "vitest";

import { Position, type trackedArch, Velocity } from "../../benchmarks/archetypes.js";
import { DT, makeFrameWorld, makeThroughputWorld } from "../../benchmarks/helpers.js";
import { frameEach, frameInlined, throughputEach } from "../../benchmarks/systems.js";
import { liveValues } from "./fixtures.js";

/** A column holding one value per row: a typed array, or a plain array for ref and string fields. */
type Column = Storage["flatColumns"][number];

/** Spawns allowed per storage while waiting for its columns to grow; far above any capacity step. */
const MAX_GROWTH_SPAWNS = 1_000_000;

/** Gap between consecutive fields' seeded values, so each field keeps its own value band. */
const SEED_FIELD_STRIDE = 10_000;

/** Added to every seeded value to keep it off integer defaults, so a missed write shows. */
const SEED_OFFSET = 0.5;

/** Every column of every component in every storage of `world`, keyed `<storage id>:<Component>.<field>`. */
function worldColumns(world: World): Map<string, Column> {
  const columns = new Map<string, Column>();
  for (const storage of world.storages.values()) {
    for (const [key, column] of storageColumns(storage)) {
      columns.set(key, column);
    }
  }
  return columns;
}

/** Every column of every component in `storage`, keyed `<storage id>:<Component>.<field>`. */
function storageColumns(storage: Storage): Map<string, Column> {
  const columns = new Map<string, Column>();
  for (const [name, descriptor] of storage.componentByName) {
    const fields = storage.columns.get(descriptor) ?? {};
    for (const [field, column] of Object.entries(fields)) {
      columns.set(`${String(storage.id)}:${name}.${field}`, column);
    }
  }
  return columns;
}

/** A copy of every column of `world`, so later writes cannot change it. */
function snapshot(world: World): Map<string, unknown[]> {
  const copies = new Map<string, unknown[]>();
  for (const [key, column] of worldColumns(world)) {
    copies.set(key, Array.from(column));
  }
  return copies;
}

/** The tracked storage's live `[x, y]` rows. */
function positionsOf(storage: Storage<typeof trackedArch>): number[][] {
  const y = liveValues(storage, Position, "y");
  return liveValues(storage, Position, "x").map((x, row) => [x, Number(y[row])]);
}

/** The tracked storage's live `[x, y]` rows after one integration step by `Velocity * DT`. */
function advancedPositions(storage: Storage<typeof trackedArch>): number[][] {
  const velocity = storage.columns.get(Velocity);
  return positionsOf(storage).map(([x = 0, y = 0], row) => [
    x + Number(velocity?.["dx"]?.[row]) * DT,
    y + Number(velocity?.["dy"]?.[row]) * DT,
  ]);
}

/**
 * Every place where two column snapshots disagree, compared with `Object.is` per element.
 *
 * @param expected - Snapshot of the world the `each()` bodies ran over.
 * @param actual - Snapshot of the world the inlined bodies ran over.
 * @returns One line per missing column, length mismatch, or differing row; empty when the two are
 * bitwise identical.
 */
function columnMismatches(
  expected: Map<string, unknown[]>,
  actual: Map<string, unknown[]>,
): string[] {
  const mismatches: string[] = [];
  const keys = new Set([...expected.keys(), ...actual.keys()]);
  for (const key of keys) {
    const want = expected.get(key);
    const got = actual.get(key);
    if (want === undefined || got === undefined) {
      mismatches.push(`${key}: present in only one world`);
      continue;
    }
    if (want.length !== got.length) {
      mismatches.push(`${key}: length ${String(want.length)} vs ${String(got.length)}`);
      continue;
    }
    for (let row = 0; row < want.length; row++) {
      if (!Object.is(want[row], got[row])) {
        mismatches.push(`${key}[${String(row)}]: ${String(want[row])} vs ${String(got[row])}`);
      }
    }
  }
  return mismatches;
}

/** Overwrites every live row of every typed column in `world` with a value unique to its row and field. */
function seed(world: World): void {
  let fieldIndex = 0;
  for (const storage of world.storages.values()) {
    for (const column of storageColumns(storage).values()) {
      fieldIndex += 1;
      if (Array.isArray(column)) {
        continue;
      }
      for (let row = 0; row < storage.n; row++) {
        column[row] = fieldIndex * SEED_FIELD_STRIDE + row + SEED_OFFSET;
      }
    }
  }
}

/**
 * Spawns into every storage of `world`, one entity at a time, until growth has replaced every one
 * of its typed columns.
 *
 * @param world - The world whose storages to grow.
 * @throws Error when a storage still holds one of its original typed columns after
 * `MAX_GROWTH_SPAWNS` spawns.
 */
function growPastCapacity(world: World): void {
  for (const storage of world.storages.values()) {
    const original = new Set(storageColumns(storage).values());
    const stillOriginal = (): boolean =>
      [...storageColumns(storage).values()].some(
        (column) => !Array.isArray(column) && original.has(column),
      );
    let spawned = 0;
    while (stillOriginal()) {
      if (spawned >= MAX_GROWTH_SPAWNS) {
        throw new Error(`storage ${String(storage.id)} never grew its columns`);
      }
      spawnMany(storage, 1);
      spawned += 1;
    }
  }
}

describe("throughputEach", () => {
  it("advances every Position by its Velocity times DT", () => {
    const ctx = makeThroughputWorld();
    seed(ctx.world);
    const expected = advancedPositions(ctx.trackedStorage);

    throughputEach(ctx.trackedStorage);

    expect(positionsOf(ctx.trackedStorage)).toStrictEqual(expected);
  });
});

describe("frameInlined", () => {
  it("leaves the columns frameEach leaves, bit for bit, after every storage grew between passes", () => {
    const viaEach = makeFrameWorld();
    const viaInlined = makeFrameWorld();
    seed(viaEach.world);
    seed(viaInlined.world);
    frameEach(viaEach);
    frameInlined(viaInlined);
    for (const { world } of [viaEach, viaInlined]) {
      growPastCapacity(world);
      seed(world);
    }

    frameEach(viaEach);
    frameInlined(viaInlined);

    expect(columnMismatches(snapshot(viaEach.world), snapshot(viaInlined.world))).toStrictEqual([]);
  });
});
