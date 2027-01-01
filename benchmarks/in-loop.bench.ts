/**
 * Entity ops on the current entity of an `each` pass: one op call per row (every second row for
 * `despawn` and `despawn_world`), each in a storage form and a world form (`_world`).
 *
 * Every world is a bare one over `tagArch`, so the numbers measure the op call and the pass around
 * it rather than world size. Each body binds its storage with `const`: the optimizer matches a
 * call's storage argument to the iterated storage only through a `const` binding, and a destructured
 * parameter is not one.
 */

import { despawn, disable, each, enable, enableMany, get, has, hasAny, set } from "ecstatic";
import type { Storage, World } from "ecstatic";
import { bench } from "repset";

import { Alive, Position, Shield, tagArch } from "./archetypes.js";
import { manualBench, warmedBench } from "./cases.js";
import { makeBareWorld } from "./worlds.js";

// Accumulated reads and entity counts, kept in a module-level sink so V8 cannot elide the passes.
let _sink = 0;

interface TagCtx {
  world: World;
  storage: Storage<typeof tagArch>;
}

/** A bare world of `tagArch` entities, both optionals disabled on every row. */
function makeTagWorld(): TagCtx {
  return makeBareWorld(tagArch);
}

/** A bare world of `tagArch` entities, both optionals enabled on every row. */
function makeEnabledWorld(): TagCtx {
  const ctx = makeBareWorld(tagArch);
  enableMany(ctx.storage, { Alive: true, Shield: true });
  return ctx;
}

/**
 * Build a warm world: one empty `each` pass runs over its storage before any timing.
 *
 * The first pass over a storage builds its pooled view. Running that pass here keeps the build out
 * of the timed call, which `manualBench` gives a fresh world each time.
 *
 * @returns A bare world of `tagArch` entities and their storage, both optionals disabled on every
 *   row.
 */
function makeWarmTagWorld(): TagCtx {
  const ctx = makeBareWorld(tagArch);
  each(ctx.storage, () => {});
  return ctx;
}

bench(
  "in-loop/has",
  warmedBench(makeEnabledWorld, (ctx) => {
    const storage = ctx.storage;
    each(storage, (e) => {
      if (has(storage, e.id, Alive)) {
        _sink += 1;
      }
    });
  }),
);

bench(
  "in-loop/has_world",
  warmedBench(makeEnabledWorld, (ctx) => {
    const storage = ctx.storage;
    const world = ctx.world;
    each(storage, (e) => {
      if (has(world, e.id, Alive)) {
        _sink += 1;
      }
    });
  }),
);

bench(
  "in-loop/has_array",
  warmedBench(makeEnabledWorld, (ctx) => {
    const storage = ctx.storage;
    each(storage, (e) => {
      if (has(storage, e.id, [Alive, Shield])) {
        _sink += 1;
      }
    });
  }),
);

bench(
  "in-loop/has_array_world",
  warmedBench(makeEnabledWorld, (ctx) => {
    const storage = ctx.storage;
    const world = ctx.world;
    each(storage, (e) => {
      if (has(world, e.id, [Alive, Shield])) {
        _sink += 1;
      }
    });
  }),
);

bench(
  "in-loop/has_any",
  warmedBench(makeEnabledWorld, (ctx) => {
    const storage = ctx.storage;
    each(storage, (e) => {
      if (hasAny(storage, e.id, [Alive, Shield])) {
        _sink += 1;
      }
    });
  }),
);

bench(
  "in-loop/has_any_world",
  warmedBench(makeEnabledWorld, (ctx) => {
    const storage = ctx.storage;
    const world = ctx.world;
    each(storage, (e) => {
      if (hasAny(world, e.id, [Alive, Shield])) {
        _sink += 1;
      }
    });
  }),
);

// enable and disable write the row's mask whether or not the bit changes, so every call after the
// first repeats identical work and the world can be shared.
bench(
  "in-loop/enable",
  warmedBench(makeTagWorld, (ctx) => {
    const storage = ctx.storage;
    each(storage, (e) => {
      enable(storage, e.id, Alive);
    });
  }),
);

bench(
  "in-loop/enable_world",
  warmedBench(makeTagWorld, (ctx) => {
    const storage = ctx.storage;
    const world = ctx.world;
    each(storage, (e) => {
      enable(world, e.id, Alive);
    });
  }),
);

bench(
  "in-loop/enable_values",
  warmedBench(makeTagWorld, (ctx) => {
    const storage = ctx.storage;
    each(storage, (e) => {
      enable(storage, e.id, Shield, { hp: 1 });
    });
  }),
);

bench(
  "in-loop/enable_values_world",
  warmedBench(makeTagWorld, (ctx) => {
    const storage = ctx.storage;
    const world = ctx.world;
    each(storage, (e) => {
      enable(world, e.id, Shield, { hp: 1 });
    });
  }),
);

bench(
  "in-loop/disable",
  warmedBench(makeEnabledWorld, (ctx) => {
    const storage = ctx.storage;
    each(storage, (e) => {
      disable(storage, e.id, Alive);
    });
  }),
);

bench(
  "in-loop/disable_world",
  warmedBench(makeEnabledWorld, (ctx) => {
    const storage = ctx.storage;
    const world = ctx.world;
    each(storage, (e) => {
      disable(world, e.id, Alive);
    });
  }),
);

bench(
  "in-loop/get_required",
  warmedBench(makeTagWorld, (ctx) => {
    const storage = ctx.storage;
    each(storage, (e) => {
      _sink += get(storage, e.id, Position.x);
    });
  }),
);

bench(
  "in-loop/get_required_world",
  warmedBench(makeTagWorld, (ctx) => {
    const storage = ctx.storage;
    const world = ctx.world;
    each(storage, (e) => {
      _sink += get(world, e.id, Position.x);
    });
  }),
);

bench(
  "in-loop/get_optional",
  warmedBench(makeEnabledWorld, (ctx) => {
    const storage = ctx.storage;
    each(storage, (e) => {
      _sink += get(storage, e.id, Shield.hp);
    });
  }),
);

bench(
  "in-loop/get_optional_world",
  warmedBench(makeEnabledWorld, (ctx) => {
    const storage = ctx.storage;
    const world = ctx.world;
    each(storage, (e) => {
      _sink += get(world, e.id, Shield.hp);
    });
  }),
);

bench(
  "in-loop/set_required",
  warmedBench(makeTagWorld, (ctx) => {
    const storage = ctx.storage;
    each(storage, (e) => {
      set(storage, e.id, Position.x, 1);
    });
  }),
);

bench(
  "in-loop/set_required_world",
  warmedBench(makeTagWorld, (ctx) => {
    const storage = ctx.storage;
    const world = ctx.world;
    each(storage, (e) => {
      set(world, e.id, Position.x, 1);
    });
  }),
);

bench(
  "in-loop/set_optional",
  warmedBench(makeEnabledWorld, (ctx) => {
    const storage = ctx.storage;
    each(storage, (e) => {
      set(storage, e.id, Shield.hp, 1);
    });
  }),
);

bench(
  "in-loop/set_optional_world",
  warmedBench(makeEnabledWorld, (ctx) => {
    const storage = ctx.storage;
    const world = ctx.world;
    each(storage, (e) => {
      set(world, e.id, Shield.hp, 1);
    });
  }),
);

bench(
  "in-loop/set_record",
  warmedBench(makeTagWorld, (ctx) => {
    const storage = ctx.storage;
    each(storage, (e) => {
      set(storage, e.id, Position, { x: 1, y: 2 });
    });
  }),
);

bench(
  "in-loop/set_record_world",
  warmedBench(makeTagWorld, (ctx) => {
    const storage = ctx.storage;
    const world = ctx.world;
    each(storage, (e) => {
      set(world, e.id, Position, { x: 1, y: 2 });
    });
  }),
);

// Every second entity, so the swap-and-pop moves a row rather than always popping the last one.
bench(
  "in-loop/despawn",
  manualBench(makeWarmTagWorld, (ctx) => {
    const storage = ctx.storage;
    let count = 0;
    each(storage, (e) => {
      count += 1;
      if (count % 2 === 0) {
        despawn(storage, e.id);
      }
    });
    _sink += count;
  }),
);

bench(
  "in-loop/despawn_world",
  manualBench(makeWarmTagWorld, (ctx) => {
    const storage = ctx.storage;
    const world = ctx.world;
    let count = 0;
    each(storage, (e) => {
      count += 1;
      if (count % 2 === 0) {
        despawn(world, e.id);
      }
    });
    _sink += count;
  }),
);
