/**
 * The operations the allocation gate measures, each registered as the repset
 * case `alloc/<op>`, where `<op>` is its budget-table name.
 *
 * Each builder returns a world and a steady-state body, which leaves the world
 * in the state its next call starts from:
 *
 * - A body that enables or links disables or unlinks again before returning.
 * - A spawn/despawn body despawns every entity it spawns, so the entity counts
 *   come back, but each slot returns to the freelist at its next generation:
 *   ids differ from one call to the next.
 * - A body that writes (`set_1field`, `set_record`, `resource_set`,
 *   `resource_reset`) writes the same values on every call, so its world is
 *   stable from the first call on, not from setup.
 *
 * Every body runs its operation `DEFAULT_N` times (or once over a
 * `DEFAULT_N`-entity population), which is the divisor the gate reports
 * bytes/op against.
 *
 * A body that reads values returns what it read, totalled from zero on every
 * call: an accumulator kept across calls grows past the small-integer range
 * on a long run, and every add then allocates.
 */

import {
  alive,
  countSources,
  createWorld,
  despawn,
  despawnMany,
  destroyWorld,
  disable,
  each,
  enable,
  type EntityId,
  get,
  getResource,
  getSources,
  getTarget,
  has,
  hasAny,
  hasSources,
  link,
  query,
  querySources,
  register,
  resetResource,
  set,
  setResource,
  spawn,
  spawnMany,
  unlink,
  type World,
} from "ecstatic";
import { bench } from "repset";

import {
  Alive,
  Follows,
  linkArch,
  Owner,
  ownedArch,
  Position,
  Score,
  Shield,
  spawnArch,
  tagArch,
  Velocity,
} from "../archetypes.js";
import { benchCreateWorld, DEFAULT_N } from "../helpers.js";

/**
 * A gated op: the world it runs against and the steady-state body measured over `DEFAULT_N`; a
 * reading body returns what it read.
 */
interface AllocOp {
  world: World;
  body: () => unknown;
}

/** Builds a fresh op — repset calls it once per process, so builders must not share mutable state. */
type OpBuilder = () => AllocOp;

/**
 * Build a world of `DEFAULT_N` optional-relation sources plus one shared target.
 *
 * @param linked - When `true`, every source is linked to the target through `Owner` during setup,
 * so bodies that read relations have links to read.
 * @returns The world, the source ids in spawn order, and the target id; the target is spawned
 * first, from the same storage.
 */
function linkedWorld(linked: boolean): { world: World; sources: EntityId[]; target: EntityId } {
  const world = createWorld();
  const storage = register(world, linkArch);
  const target = spawn(storage);
  const sources: EntityId[] = [];
  for (let i = 0; i < DEFAULT_N; i++) sources.push(spawn(storage));
  if (linked) for (const id of sources) link(world, id, Owner, target);
  return { world, sources, target };
}

const iterationOps: Record<string, OpBuilder> = {
  each_all() {
    const { world, trackedStorage: storage } = benchCreateWorld({ noBackground: true });
    const body = (): number => {
      let sum = 0;
      each(storage, (e) => {
        sum += e.Position.x;
      });
      return sum;
    };
    return { world, body };
  },
  each_filtered() {
    const { world, trackedStorage: storage, tracked } = benchCreateWorld({ noBackground: true });
    tracked.forEach((id, i) => {
      if (i % 2 === 0) enable(storage, id, Alive);
    });
    const body = (): number => {
      let sum = 0;
      each(storage, [Alive], (e) => {
        sum += e.Position.x;
      });
      return sum;
    };
    return { world, body };
  },
  query_hot() {
    const { world } = benchCreateWorld();
    const body = (): number => {
      let sum = 0;
      query(world, [Position, Velocity], (e) => {
        sum += e.Position.x;
      });
      return sum;
    };
    return { world, body };
  },
};

const accessOps: Record<string, OpBuilder> = {
  get_1field() {
    const { world, trackedStorage: storage, tracked } = benchCreateWorld();
    const body = (): number => {
      let sum = 0;
      for (const id of tracked) sum += get(storage, id, Position.x);
      return sum;
    };
    return { world, body };
  },
  get_2field() {
    const { world, trackedStorage: storage, tracked } = benchCreateWorld();
    const body = (): number => {
      let sum = 0;
      for (const id of tracked) sum += get(storage, id, Position.x) + get(storage, id, Position.y);
      return sum;
    };
    return { world, body };
  },
  set_1field() {
    const { world, trackedStorage: storage, tracked } = benchCreateWorld();
    const body = (): void => {
      for (const id of tracked) set(storage, id, Position.x, get(storage, id, Position.x));
    };
    return { world, body };
  },
  set_record() {
    const { world, trackedStorage: storage, tracked } = benchCreateWorld();
    const values = { x: 1, y: 2 };
    const body = (): void => {
      for (const id of tracked) set(storage, id, Position, values);
    };
    return { world, body };
  },
  has() {
    const { world, trackedStorage: storage, tracked } = benchCreateWorld();
    const body = (): number => {
      let count = 0;
      for (const id of tracked) if (has(storage, id, Alive)) count += 1;
      return count;
    };
    return { world, body };
  },
  has_any() {
    const { world, trackedStorage: storage, tracked } = benchCreateWorld();
    const comps: [typeof Alive] = [Alive];
    const body = (): number => {
      let count = 0;
      for (const id of tracked) if (hasAny(storage, id, comps)) count += 1;
      return count;
    };
    return { world, body };
  },
  alive() {
    const { world, trackedStorage: storage, tracked } = benchCreateWorld();
    const body = (): number => {
      let count = 0;
      for (const id of tracked) if (alive(storage, id)) count += 1;
      return count;
    };
    return { world, body };
  },
};

/**
 * `enable` and `disable` share one toggle body: neither can be steady-state alone.
 *
 * @returns A fresh op on a default world whose body enables `Alive` on every tracked entity, then
 * disables it again; the measured bytes cover both halves.
 */
function toggleOp(): AllocOp {
  const { world, trackedStorage: storage, tracked } = benchCreateWorld();
  const body = (): void => {
    for (const id of tracked) enable(storage, id, Alive);
    for (const id of tracked) disable(storage, id, Alive);
  };
  return { world, body };
}

const optionalOps: Record<string, OpBuilder> = {
  enable: toggleOp,
  disable: toggleOp,
  enable_data() {
    const world = createWorld();
    const storage = register(world, tagArch);
    const ids: EntityId[] = Array.from({ length: DEFAULT_N }, () => spawn(storage));
    const values = { hp: 5 };
    const body = (): void => {
      for (const id of ids) enable(storage, id, Shield, values);
      for (const id of ids) disable(storage, id, Shield);
    };
    return { world, body };
  },
};

const lifecycleOps: Record<string, OpBuilder> = {
  spawn_despawn() {
    const world = createWorld();
    const storage = register(world, spawnArch);
    const ids: EntityId[] = Array.from({ length: DEFAULT_N }, () => spawn(storage));
    despawnMany(storage, ids);
    const body = (): void => {
      for (let i = 0; i < DEFAULT_N; i++) ids[i] = spawn(storage);
      for (const id of ids) despawn(storage, id);
    };
    return { world, body };
  },
  spawn_despawn_many() {
    const world = createWorld();
    const storage = register(world, spawnArch);
    const body = (): void => {
      spawnMany(storage, DEFAULT_N);
      despawnMany(storage);
    };
    return { world, body };
  },
  spawn_despawn_many_out() {
    const world = createWorld();
    const storage = register(world, spawnArch);
    const out: EntityId[] = Array.from({ length: DEFAULT_N }, () => spawn(storage));
    despawnMany(storage, out);
    const body = (): void => {
      spawnMany(storage, DEFAULT_N, out);
      despawnMany(storage, out);
    };
    return { world, body };
  },
};

const resourceOps: Record<string, OpBuilder> = {
  resource_get() {
    const world = createWorld();
    const body = (): number => {
      let sum = 0;
      for (let i = 0; i < DEFAULT_N; i++) sum += getResource(world, Score).value;
      return sum;
    };
    return { world, body };
  },
  resource_set() {
    const world = createWorld();
    const values = { value: 1 };
    const body = (): void => {
      for (let i = 0; i < DEFAULT_N; i++) setResource(world, Score, values);
    };
    return { world, body };
  },
  resource_reset() {
    const world = createWorld();
    const body = (): void => {
      for (let i = 0; i < DEFAULT_N; i++) resetResource(world, Score);
    };
    return { world, body };
  },
};

/**
 * `link` and `unlink` share one pair body: neither can be steady-state alone.
 *
 * @returns A fresh op on an unlinked `linkedWorld` whose body links every source to the target
 * through `Owner`, then unlinks it again; the measured bytes cover both halves.
 */
function linkUnlinkOp(): AllocOp {
  const { world, sources, target } = linkedWorld(false);
  const body = (): void => {
    for (const id of sources) link(world, id, Owner, target);
    for (const id of sources) unlink(world, id, Owner);
  };
  return { world, body };
}

const relationOps: Record<string, OpBuilder> = {
  rel_link: linkUnlinkOp,
  rel_unlink: linkUnlinkOp,
  rel_link_with_data() {
    const { world, sources, target } = linkedWorld(false);
    const values = { offset: 3 };
    const body = (): void => {
      for (const id of sources) link(world, id, Follows, target, values);
      for (const id of sources) unlink(world, id, Follows);
    };
    return { world, body };
  },
  rel_get_target() {
    const { world, sources, target } = linkedWorld(true);
    const body = (): number => {
      let count = 0;
      for (const id of sources) if (getTarget(world, id, Owner) === target) count += 1;
      return count;
    };
    return { world, body };
  },
  rel_count_sources() {
    const { world, target } = linkedWorld(true);
    const body = (): number => {
      let sum = 0;
      for (let i = 0; i < DEFAULT_N; i++) sum += countSources(world, Owner, target);
      return sum;
    };
    return { world, body };
  },
  rel_has_sources() {
    const { world, target } = linkedWorld(true);
    const body = (): number => {
      let count = 0;
      for (let i = 0; i < DEFAULT_N; i++) if (hasSources(world, Owner, target)) count += 1;
      return count;
    };
    return { world, body };
  },
  rel_query_sources() {
    const { world, target } = linkedWorld(true);
    const body = (): number => {
      let sum = 0;
      querySources(world, Owner, target, (e) => {
        sum += e.id;
      });
      return sum;
    };
    return { world, body };
  },
  rel_get_sources() {
    const { world, target } = linkedWorld(true);
    const out: EntityId[] = [];
    const body = (): number => getSources(world, Owner, target, out).length;
    return { world, body };
  },
  rel_spawn_despawn() {
    const world = createWorld();
    const targets = register(world, linkArch);
    const storage = register(world, ownedArch);
    const overrides = { Follows: { target: spawn(targets) } };
    const ids: EntityId[] = Array.from({ length: DEFAULT_N }, () => spawn(storage, overrides));
    despawnMany(storage, ids);
    const body = (): void => {
      for (let i = 0; i < DEFAULT_N; i++) ids[i] = spawn(storage, overrides);
      for (const id of ids) despawn(storage, id);
    };
    return { world, body };
  },
};

/** Every gated op, keyed by its `ALLOC_BUDGETS` name. */
const ALLOC_OPS: Readonly<Record<string, OpBuilder>> = {
  ...iterationOps,
  ...accessOps,
  ...optionalOps,
  ...lifecycleOps,
  ...resourceOps,
  ...relationOps,
};

for (const [name, build] of Object.entries(ALLOC_OPS)) {
  bench(`alloc/${name}`, {
    setup: build,
    fn: (op) => op.body(),
    teardown: (op) => {
      destroyWorld(op.world);
    },
  });
}
