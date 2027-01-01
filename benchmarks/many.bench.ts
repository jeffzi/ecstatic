/**
 * Batch lifecycle: one `spawnMany`/`despawnMany` call covering what the
 * entity suite does with N individual calls.
 *
 * Every body consumes the world it runs against, so all of these run under
 * `manualBench`, which builds fresh worlds untimed, one per body run a sample
 * times.
 */

import { despawnMany, register, spawn, spawnMany } from "ecstatic";
import type { EntityId } from "ecstatic";
import { bench } from "repset";

import { emptyArch, spawnArch } from "./archetypes.js";
import { manualBench } from "./cases.js";
import { shuffle } from "./random.js";
import { benchCreateWorld, benchRandom } from "./worlds.js";

// Accumulated batch sizes, kept in a module-level sink so V8 cannot elide the calls.
let _sink = 0;

bench(
  "many/spawn_empty",
  manualBench(
    () => {
      const ctx = benchCreateWorld();
      return { ...ctx, emptyStorage: register(ctx.world, emptyArch) };
    },
    ({ n, emptyStorage }) => {
      _sink += spawnMany(emptyStorage, n).length;
    },
  ),
);

bench(
  "many/spawn_with_data",
  manualBench(
    () => {
      const ctx = benchCreateWorld();
      return { ...ctx, spawnStorage: register(ctx.world, spawnArch) };
    },
    ({ n, spawnStorage }) => {
      _sink += spawnMany(spawnStorage, n, { Position: { x: 0, y: 0 } }).length;
    },
  ),
);

// Writes into a caller-owned array instead of returning a fresh one. Setup runs
// a full spawn/despawn cycle first so the buffer is already grown to N and the
// timed call measures reuse, not the growth it would otherwise pay for once.
bench(
  "many/spawn_out_reuse",
  manualBench(
    () => {
      const ctx = benchCreateWorld();
      const spawnStorage = register(ctx.world, spawnArch);
      const out: EntityId[] = [];
      spawnMany(spawnStorage, ctx.n, { Position: { x: 0, y: 0 } }, out);
      despawnMany(spawnStorage, out);
      return { ...ctx, spawnStorage, out };
    },
    ({ n, spawnStorage, out }) => {
      spawnMany(spawnStorage, n, { Position: { x: 0, y: 0 } }, out);
    },
  ),
);

bench(
  "many/despawn",
  manualBench(benchCreateWorld, ({ trackedStorage, tracked }) => {
    despawnMany(trackedStorage, tracked);
  }),
);

bench(
  "many/despawn_half",
  manualBench(
    () => {
      const ctx = benchCreateWorld();
      return { ...ctx, trackedHalf: ctx.tracked.slice(0, Math.floor(ctx.n / 2)) };
    },
    ({ trackedStorage, trackedHalf }) => {
      despawnMany(trackedStorage, trackedHalf);
    },
  ),
);

// The all-entities overload: no ID list to walk, so the storage can clear its
// rows wholesale instead of swap-and-popping each one.
bench(
  "many/despawn_all",
  manualBench(benchCreateWorld, ({ trackedStorage }) => {
    despawnMany(trackedStorage);
  }),
);

// IDs from two archetypes, shuffled together, despawned through the world
// rather than a storage — each ID has to be routed to its own storage first.
bench(
  "many/despawn_world",
  manualBench(
    () => {
      const ctx = benchCreateWorld();
      const spawnStorage = register(ctx.world, spawnArch);
      const half = Math.floor(ctx.n / 2);

      const mixed: EntityId[] = ctx.tracked.slice(0, half);
      for (let i = 1; i <= ctx.n - half; i++) {
        mixed.push(spawn(spawnStorage, { Position: { x: i, y: i * 2 } }));
      }
      shuffle(mixed, benchRandom());

      return { world: ctx.world, mixed };
    },
    ({ world, mixed }) => {
      despawnMany(world, mixed);
    },
  ),
);
