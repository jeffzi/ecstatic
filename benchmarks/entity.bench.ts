/**
 * Single-entity lifecycle: `spawn`, `despawn`, `alive`, one call at a time.
 *
 * Bodies that leave the population changed run under `manualBench`, which
 * builds fresh worlds untimed, one per body run a sample times. `spawn_recycle`
 * and `alive_check` restore what they touch, so they reuse one world instead.
 */

import { alive, despawn, register, spawn } from "ecstatic";
import type { EntityId } from "ecstatic";
import { bench } from "repset";

import { emptyArch, spawnArch } from "./archetypes.js";
import { manualBench, warmedBench } from "./cases.js";
import { shuffle } from "./random.js";
import { benchCreateWorld, benchRandom } from "./worlds.js";

// Accumulated spawn IDs and alive hits, kept in a module-level sink so V8 cannot elide the calls.
let _sink = 0;

bench(
  "entity/spawn_empty",
  manualBench(
    () => {
      const ctx = benchCreateWorld();
      return { ...ctx, emptyStorage: register(ctx.world, emptyArch) };
    },
    ({ n, emptyStorage }) => {
      for (let i = 0; i < n; i++) {
        _sink += spawn(emptyStorage);
      }
    },
  ),
);

bench(
  "entity/spawn_with_data",
  manualBench(
    () => {
      const ctx = benchCreateWorld();
      return { ...ctx, spawnStorage: register(ctx.world, spawnArch) };
    },
    ({ n, spawnStorage }) => {
      for (let i = 0; i < n; i++) {
        _sink += spawn(spawnStorage, { Position: { x: 0, y: 0 } });
      }
    },
  ),
);

// Same spawn as spawn_with_data, but the overrides object is allocated once and
// passed by reference on every call — the delta is what building a fresh
// override literal per spawn costs.
bench(
  "entity/spawn_indirect",
  manualBench(
    () => {
      const ctx = benchCreateWorld();
      return { ...ctx, spawnStorage: register(ctx.world, spawnArch) };
    },
    ({ n, spawnStorage }) => {
      const overrides = { Position: { x: 0, y: 0 } };
      for (let i = 0; i < n; i++) {
        _sink += spawn(spawnStorage, overrides);
      }
    },
  ),
);

bench(
  "entity/despawn",
  manualBench(benchCreateWorld, ({ n, trackedStorage, tracked }) => {
    for (let i = 0; i < n; i++) {
      // oxlint-disable-next-line typescript/no-non-null-assertion -- i < n = tracked.length
      despawn(trackedStorage, tracked[i]!);
    }
  }),
);

// Net-neutral: despawns all N tracked entities, then spawns N back, so the
// population is unchanged at the end of every iteration and the freelist is
// exercised in its steady state.
bench(
  "entity/spawn_recycle",
  warmedBench(benchCreateWorld, ({ n, trackedStorage: storage, tracked }) => {
    for (let i = 0; i < n; i++) {
      // oxlint-disable-next-line typescript/no-non-null-assertion -- i < n = tracked.length
      despawn(storage, tracked[i]!);
    }
    for (let i = 0; i < n; i++) {
      tracked[i] = spawn(storage);
    }
    // oxlint-disable-next-line typescript/no-non-null-assertion -- n ≥ 1 and tracked has n elements after the refill
    _sink += tracked[n - 1]!;
  }),
);

// Half the IDs checked are stale — the ones spawned and immediately despawned
// during setup — so the generation comparison takes both outcomes.
bench(
  "entity/alive_check",
  warmedBench(
    () => {
      const { world, n, trackedStorage: storage, tracked } = benchCreateWorld();

      const stale: EntityId[] = [];
      for (let i = 0; i < n; i++) {
        stale.push(spawn(storage));
      }
      for (let i = 0; i < n; i++) {
        // oxlint-disable-next-line typescript/no-non-null-assertion -- i < n = stale.length
        despawn(storage, stale[i]!);
      }

      const mixed = [...tracked, ...stale];
      shuffle(mixed, benchRandom());
      return { world, storage, mixed };
    },
    ({ storage, mixed }) => {
      for (let i = 0; i < mixed.length; i++) {
        // oxlint-disable-next-line typescript/no-non-null-assertion -- i < mixed.length
        if (alive(storage, mixed[i]!)) {
          _sink += 1;
        }
      }
    },
  ),
);
