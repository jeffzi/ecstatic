/**
 * `each` over a list of storages: one call that names them all in an array literal, against one
 * call per storage.
 *
 * Every world holds `DEFAULT_N` entities split evenly across the storages its benchmark lists and
 * nothing else, so the group varies the number of storages, the filter and the body, never the size
 * of the population. The filtered benchmarks visit the half of it whose `Shield` is enabled.
 *
 * A benchmark and its `_separate` counterpart must differ only in how they pass the storages. They
 * share a world builder, and their callbacks are the same text. Each callback is written out in its
 * call, since the optimizer compiles only an inline one.
 */

import { each, enable, register } from "ecstatic";
import type { Storage, World } from "ecstatic";
import { bench } from "repset";

import {
  buff1Arch,
  buff2Arch,
  buff3Arch,
  buff4Arch,
  burningTagArch,
  Shield,
  tagArch,
} from "./archetypes.js";
import { warmedBench } from "./cases.js";
import { makeStorageListWorld } from "./worlds.js";

// Accumulated field reads, kept in a module-level sink so V8 cannot elide the passes.
let _sink = 0;

interface TwoStorages {
  world: World;
  a: Storage<typeof buff1Arch>;
  b: Storage<typeof buff2Arch>;
}

function makeTwoStorages(): TwoStorages {
  const { world } = makeStorageListWorld([buff1Arch, buff2Arch]);
  return { world, a: register(world, buff1Arch), b: register(world, buff2Arch) };
}

interface FourStorages extends TwoStorages {
  c: Storage<typeof buff3Arch>;
  d: Storage<typeof buff4Arch>;
}

function makeFourStorages(): FourStorages {
  const { world } = makeStorageListWorld([buff1Arch, buff2Arch, buff3Arch, buff4Arch]);
  return {
    world,
    a: register(world, buff1Arch),
    b: register(world, buff2Arch),
    c: register(world, buff3Arch),
    d: register(world, buff4Arch),
  };
}

interface ShieldStorages {
  world: World;
  a: Storage<typeof tagArch>;
  b: Storage<typeof burningTagArch>;
}

/** Two storages that hold `Shield` as an optional, enabled with 100 `hp` on every second row. */
function makeShieldStorages(): ShieldStorages {
  const { world, ids } = makeStorageListWorld([tagArch, burningTagArch]);
  for (const id of ids.filter((_, index) => index % 2 === 1)) {
    enable(world, id, Shield, { hp: 100 });
  }
  return { world, a: register(world, tagArch), b: register(world, burningTagArch) };
}

bench(
  "storage-list/across_2arch",
  warmedBench(makeTwoStorages, ({ a, b }) => {
    each([a, b], (e) => {
      _sink += e.Position.x;
    });
  }),
);

bench(
  "storage-list/across_2arch_separate",
  warmedBench(makeTwoStorages, ({ a, b }) => {
    each(a, (e) => {
      _sink += e.Position.x;
    });
    each(b, (e) => {
      _sink += e.Position.x;
    });
  }),
);

bench(
  "storage-list/across_4arch",
  warmedBench(makeFourStorages, ({ a, b, c, d }) => {
    each([a, b, c, d], (e) => {
      _sink += e.Position.x;
    });
  }),
);

bench(
  "storage-list/across_4arch_separate",
  warmedBench(makeFourStorages, ({ a, b, c, d }) => {
    each(a, (e) => {
      _sink += e.Position.x;
    });
    each(b, (e) => {
      _sink += e.Position.x;
    });
    each(c, (e) => {
      _sink += e.Position.x;
    });
    each(d, (e) => {
      _sink += e.Position.x;
    });
  }),
);

function scale(x: number): number {
  return x * 2;
}

// The call to a helper makes this body hazard-bearing, as in `iteration/helper_call`: a call may
// spawn past a storage's capacity and reallocate its columns. Inlining `scale` would make the body
// hazard-free and lose that measurement. Keep `scale` declared in this file: importing it from a
// shared module changes the timings on Node and Chromium.
bench(
  "storage-list/helper_call",
  warmedBench(makeTwoStorages, ({ a, b }) => {
    each([a, b], (e) => {
      _sink += scale(e.Position.x);
    });
  }),
);

bench(
  "storage-list/helper_call_separate",
  warmedBench(makeTwoStorages, ({ a, b }) => {
    each(a, (e) => {
      _sink += scale(e.Position.x);
    });
    each(b, (e) => {
      _sink += scale(e.Position.x);
    });
  }),
);

bench(
  "storage-list/filtered",
  warmedBench(makeShieldStorages, ({ a, b }) => {
    each([a, b], { all: [Shield] }, (e) => {
      e.Shield.hp -= 1;
    });
  }),
);

bench(
  "storage-list/filtered_separate",
  warmedBench(makeShieldStorages, ({ a, b }) => {
    each(a, { all: [Shield] }, (e) => {
      e.Shield.hp -= 1;
    });
    each(b, { all: [Shield] }, (e) => {
      e.Shield.hp -= 1;
    });
  }),
);

const SHIELDED = { all: [Shield] } as const;

bench(
  "storage-list/filtered_const",
  warmedBench(makeShieldStorages, ({ a, b }) => {
    each([a, b], SHIELDED, (e) => {
      e.Shield.hp -= 1;
    });
  }),
);

bench(
  "storage-list/filtered_const_separate",
  warmedBench(makeShieldStorages, ({ a, b }) => {
    each(a, SHIELDED, (e) => {
      e.Shield.hp -= 1;
    });
    each(b, SHIELDED, (e) => {
      e.Shield.hp -= 1;
    });
  }),
);
