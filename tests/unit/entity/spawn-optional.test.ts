import { describe, expect, it } from "vitest";

import type { ComponentDescriptor } from "../../../src/ecstatic/component.js";
import {
  archetype,
  components,
  createWorld,
  despawn,
  despawnMany,
  each,
  enable,
  enableMany,
  type EntityId,
  get,
  getSources,
  getTarget,
  has,
  hasAny,
  register,
  relation,
  spawn,
  spawnMany,
} from "../../../src/ecstatic/index.js";

const { SpawnOptPosition: Position } = components({
  SpawnOptPosition: { x: 0, y: 0 },
});
const { SpawnOptShield: Shield } = components({
  SpawnOptShield: { hp: 50, defense: 10 },
});
const { SpawnOptStunned: Stunned } = components({ SpawnOptStunned: {} });
const { SpawnOptOnFire: OnFire } = components({ SpawnOptOnFire: {} });

/** A storage of positions with the given optional components, in a new world. */
function createStorage<const O extends readonly ComponentDescriptor[]>(optionals: O) {
  const world = createWorld();
  return register(world, archetype([Position], optionals));
}

describe("spawn with optionals", () => {
  it("leaves an optional component disabled by default", () => {
    const storage = createStorage([Stunned]);

    const id = spawn(storage);

    expect(has(storage, id, Stunned)).toBe(false);
  });

  it("enables an optional data component and patches listed fields on record override", () => {
    const storage = createStorage([Shield]);

    const id = spawn(storage, { SpawnOptShield: { hp: 200 } });

    expect(has(storage, id, Shield)).toBe(true);
    expect(get(storage, id, Shield.hp)).toBe(200);
    expect(get(storage, id, Shield.defense)).toBe(10);
  });

  it("leaves optionals disabled on override false or omission", () => {
    const storage = createStorage([Stunned, OnFire]);

    const id = spawn(storage, { SpawnOptStunned: false });

    expect(hasAny(storage, id, [Stunned, OnFire])).toBe(false);
  });

  it("reflects exactly the enabled set for mixed overrides", () => {
    const storage = createStorage([Shield, Stunned, OnFire]);

    const id = spawn(storage, {
      SpawnOptPosition: { x: 5, y: 0 },
      SpawnOptShield: true,
      SpawnOptStunned: true,
    });

    expect(get(storage, id, Position.x)).toBe(5);
    expect(get(storage, id, Position.y)).toBe(0);
    expect(has(storage, id, [Shield, Stunned])).toBe(true);
    expect(has(storage, id, OnFire)).toBe(false);
  });

  it("applies the optional override grammar to every entity in spawnMany", () => {
    const storage = createStorage([Shield, Stunned]);

    const ids = spawnMany(storage, 3, { SpawnOptShield: { hp: 75 }, SpawnOptStunned: false });

    expect(ids.map((id) => has(storage, id, Shield))).toStrictEqual([true, true, true]);
    expect(ids.map((id) => has(storage, id, Stunned))).toStrictEqual([false, false, false]);
    expect(ids.map((id) => get(storage, id, Shield.hp))).toStrictEqual([75, 75, 75]);
    expect(ids.map((id) => get(storage, id, Shield.defense))).toStrictEqual([10, 10, 10]);
  });
});

describe("spawn pre-population on recycled slots", () => {
  it("re-populates optional defaults on a recycled slot", () => {
    const storage = createStorage([Shield]);

    const idA = spawn(storage, { SpawnOptShield: { hp: 99, defense: 7 } });
    despawn(storage, idA);

    const idB = spawn(storage);

    // Enabling without values shows what the disabled component holds.
    enable(storage, idB, Shield);

    expect(get(storage, idB, Shield.hp)).toBe(50);
    expect(get(storage, idB, Shield.defense)).toBe(10);
  });

  it("re-populates optional defaults on recycled slots through the spawnMany batch path", () => {
    const storage = createStorage([Shield]);

    spawnMany(storage, 3, { SpawnOptShield: { hp: 99, defense: 7 } });
    despawnMany(storage);

    const ids = spawnMany(storage, 3);

    expect(ids.map((id) => has(storage, id, Shield))).toStrictEqual([false, false, false]);
    // Enabling without values shows what the disabled component holds.
    enableMany(storage, { SpawnOptShield: true });
    expect(ids.map((id) => get(storage, id, Shield.hp))).toStrictEqual([50, 50, 50]);
    expect(ids.map((id) => get(storage, id, Shield.defense))).toStrictEqual([10, 10, 10]);
  });
});

describe("spawn mixing optional relations with plain optionals", () => {
  it("enables the plain optional and leaves the omitted relation unlinked", () => {
    const Follows = relation("SpawnOptRelation_Follows");
    const world = createWorld();
    const storage = register(world, archetype([Position], [Shield, Follows]));

    const id = spawn(storage, { SpawnOptShield: { hp: 7 } });

    expect(has(storage, id, Shield)).toBe(true);
    expect(getTarget(world, id, Follows)).toBeUndefined();
    const linked: number[] = [];
    each(storage, { all: [Follows] }, (e) => {
      linked.push(e.id);
    });
    expect(linked).toStrictEqual([]);
  });

  it("spawnMany birth-links every row of the batch to the optional relation's target", () => {
    const Owner = relation("SpawnOptRelation_BatchOwner");
    const world = createWorld();
    const storage = register(world, archetype([Position], [Owner]));
    const target = spawn(register(world, archetype([Position])));
    spawn(storage);

    const ids = spawnMany(storage, 3, { SpawnOptRelation_BatchOwner: { target } });

    expect(getSources(world, Owner, target)).toStrictEqual(ids);
    expect(ids.map((id) => get(storage, id, Owner.target))).toStrictEqual([target, target, target]);
  });

  it("birth-links and enables an optional relation whose record the overrides key yields on its single read", () => {
    const Owner = relation("SpawnOptRelation_ReadOnceRecordOwner");
    const world = createWorld();
    const storage = register(world, archetype([Position], [Owner]));
    const target = spawn(register(world, archetype([Position])));
    let reads = 0;
    const overrides = {
      get SpawnOptRelation_ReadOnceRecordOwner(): { target: EntityId } | false {
        reads += 1;
        return reads === 1 ? { target } : false;
      },
    };

    const id = spawn(storage, overrides);

    const linked: number[] = [];
    each(storage, { all: [Owner] }, (e) => {
      linked.push(e.id);
    });

    expect(linked).toStrictEqual([id]);
    expect(get(storage, id, Owner.target)).toBe(target);
    expect(getSources(world, Owner, target)).toStrictEqual([id]);
    expect(reads).toBe(1);
  });
});
