/**
 * Random-access reads and writes: `get`/`set` against N shuffled entity IDs.
 *
 * Every body is net-neutral — it reads or overwrites fields without changing
 * the population — so the world is built once per bench and reused across
 * every sample.
 */

import { get, set } from "ecstatic";
import { bench } from "repset";

import { Position, Velocity } from "./archetypes.js";
import { warmedBench } from "./cases.js";
import { benchCreateWorld } from "./worlds.js";

// Accumulated result of every read, kept in a module-level sink so V8 cannot elide the loads.
let _sink = 0;

bench(
  "access/get_1field",
  warmedBench(benchCreateWorld, ({ n, trackedStorage: storage, tracked }) => {
    for (let i = 0; i < n; i++) {
      // oxlint-disable-next-line typescript/no-non-null-assertion -- i < n = tracked.length
      _sink += get(storage, tracked[i]!, Position.x);
    }
  }),
);

bench(
  "access/get_2field",
  warmedBench(benchCreateWorld, ({ n, trackedStorage: storage, tracked }) => {
    for (let i = 0; i < n; i++) {
      // oxlint-disable-next-line typescript/no-non-null-assertion -- i < n = tracked.length
      const id = tracked[i]!;
      const x = get(storage, id, Position.x);
      const y = get(storage, id, Position.y);
      _sink += x + y;
    }
  }),
);

bench(
  "access/get_4field",
  warmedBench(benchCreateWorld, ({ n, trackedStorage: storage, tracked }) => {
    for (let i = 0; i < n; i++) {
      // oxlint-disable-next-line typescript/no-non-null-assertion -- i < n = tracked.length
      const id = tracked[i]!;
      const x = get(storage, id, Position.x);
      const y = get(storage, id, Position.y);
      const dx = get(storage, id, Velocity.dx);
      const dy = get(storage, id, Velocity.dy);
      _sink += x + y + dx + dy;
    }
  }),
);

bench(
  "access/set_1field",
  warmedBench(benchCreateWorld, ({ n, trackedStorage: storage, tracked }) => {
    for (let i = 0; i < n; i++) {
      // oxlint-disable-next-line typescript/no-non-null-assertion -- i < n = tracked.length
      set(storage, tracked[i]!, Position.x, i + 1);
    }
  }),
);

bench(
  "access/set_record",
  warmedBench(benchCreateWorld, ({ n, trackedStorage: storage, tracked }) => {
    for (let i = 0; i < n; i++) {
      const value = i + 1;
      // oxlint-disable-next-line typescript/no-non-null-assertion -- i < n = tracked.length
      set(storage, tracked[i]!, Position, { x: value, y: value * 2 });
    }
  }),
);
