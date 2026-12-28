import { assert, describe, expect, it } from "vitest";

import { entityIndex, MAX_GEN } from "../../../src/ecstatic/entity-id.js";
import {
  alive,
  archetype,
  components,
  despawn,
  despawnMany,
  each,
  get,
  ref,
  spawn,
  spawnMany,
} from "../../../src/ecstatic/index.js";
import { createWorld, register } from "../../../src/ecstatic/world.js";

const { DespawnTestPosition: Position } = components({
  DespawnTestPosition: { x: 0, y: 0 },
});
const { DespawnTestVelocity: Velocity } = components({
  DespawnTestVelocity: { vx: 0, vy: 0 },
});

describe("despawn", () => {
  it("removes entity from archetype", () => {
    const world = createWorld();
    const Arch = archetype([Position]);
    const storage = register(world, Arch);

    const id = spawn(storage);
    despawn(storage, id);

    expect(storage.n).toBe(0);
  });

  it("keeps the values and ids of the entities around a despawned row", () => {
    const world = createWorld();
    const storage = register(world, archetype([Position]));
    const id1 = spawn(storage, { DespawnTestPosition: { x: 10 } });
    const id2 = spawn(storage, { DespawnTestPosition: { x: 30 } });
    const id3 = spawn(storage, { DespawnTestPosition: { x: 50 } });

    despawn(storage, id2);

    // Without a new occupant, a stale row index would still find the moved row's old data.
    const id4 = spawn(storage, { DespawnTestPosition: { x: 70 } });
    expect(get(storage, id1, Position.x)).toBe(10);
    expect(get(storage, id3, Position.x)).toBe(50);
    const visited: number[] = [];
    each(storage, (e) => {
      visited.push(e.id);
    });
    expect(visited).toStrictEqual([id4, id3, id1]);
  });

  it("is a no-op on stale entity ID", () => {
    const world = createWorld();
    const Arch = archetype([Position]);
    const storage = register(world, Arch);
    const id = spawn(storage);
    despawn(storage, id);

    // Spawn reuses the index with a new generation
    const newId = spawn(storage);

    // Old ID has stale generation — must be a no-op, not an error
    expect(() => {
      despawn(storage, id);
    }).not.toThrow();
    expect(alive(storage, newId)).toBe(true);
    expect(storage.n).toBe(1);
  });
});

describe("alive", () => {
  describe("storage overload", () => {
    it("returns false for stale IDs after index reuse", () => {
      const world = createWorld();
      const Arch = archetype([Position]);
      const storage = register(world, Arch);
      const oldId = spawn(storage);
      despawn(storage, oldId);
      const newId = spawn(storage);

      expect(alive(storage, oldId)).toBe(false);
      expect(alive(storage, newId)).toBe(true);
      // LIFO freelist: the freed index is reused with a bumped generation
      expect(entityIndex(newId)).toBe(entityIndex(oldId));
      expect(newId).not.toBe(oldId);
    });
  });
});

describe("despawn world overload", () => {
  it("removes entity regardless of which archetype it belongs to", () => {
    const world = createWorld();
    const Arch1 = archetype([Position]);
    const Arch2 = archetype([Velocity]);
    const storage1 = register(world, Arch1);
    const storage2 = register(world, Arch2);
    const id1 = spawn(storage1);
    const id2 = spawn(storage2);

    despawn(world, id1);
    despawn(world, id2);

    expect(storage1.n).toBe(0);
    expect(storage2.n).toBe(0);
  });
});

describe("despawn safety checks", () => {
  it("errors under DEBUG when a live ID is despawned through the wrong storage #checked", () => {
    const world = createWorld();
    const storage1 = register(world, archetype([Position]));
    const storage2 = register(world, archetype([Velocity]));
    const id = spawn(storage1);

    expect(() => {
      despawn(storage2, id);
    }).toThrow("entity ID does not belong to this storage");
  });

  it("errors under DEBUG when despawnMany lists a live ID of another storage #checked", () => {
    const world = createWorld();
    const storage1 = register(world, archetype([Position]));
    const storage2 = register(world, archetype([Velocity]));
    const id = spawn(storage1);

    expect(() => {
      despawnMany(storage2, [id]);
    }).toThrow("entity ID does not belong to this storage");
  });

  it("reissues a slot's first id after 1,023 distinct ids", () => {
    const world = createWorld();
    const storage = register(world, archetype([Position]));
    const issued: number[] = [];

    for (let i = 0; i < 1023; i++) {
      const id = spawn(storage);
      issued.push(id);
      despawn(storage, id);
    }
    const reissued = spawn(storage);

    expect(new Set(issued).size).toBe(1023);
    expect(reissued).toBe(issued[0]);
    expect(alive(storage, reissued)).toBe(true);
  });

  it("clears ref-column tail slot on despawn (GC safety)", () => {
    const { DespawnRefComp: RefComp } = components({
      DespawnRefComp: { handle: ref() },
    });

    const world = createWorld();
    const Arch = archetype([RefComp]);
    const storage = register(world, Arch);

    const obj = { data: "held" };
    const id1 = spawn(storage, { DespawnRefComp: { handle: obj } });
    spawn(storage, { DespawnRefComp: { handle: { data: "other" } } });

    despawn(storage, id1);

    const col = storage.columns.get(RefComp);

    assert(col != null);
    // After swap-pop, tail slot (index 1) must be cleared to release the ref
    expect(col["handle"]?.[1]).toBeUndefined();
  });

  it("world-form despawn is a no-op when entityArch[index] is unset", () => {
    const world = createWorld();
    const Arch = archetype([Position]);
    const storage = register(world, Arch);
    const id = spawn(storage);

    // Manually clear entityArch to simulate the branch
    const index = entityIndex(id);
    world.entityArch[index] = undefined;

    expect(() => {
      despawn(world, id);
    }).not.toThrow();
    expect(storage.n).toBe(1);
  });
});

/** Number of distinct generations a slot hands out before its ids repeat. */
const SLOT_GENERATIONS = MAX_GEN - 1;

/**
 * World with a slot one despawn away from wrapping.
 *
 * `held` is the first id the slot issued. The slot has since been despawned and
 * respawned until `occupant`, its live entity, carries the last generation:
 * freeing `occupant` is the slot's 1,023rd despawn, after which the slot's next
 * id is `held` again.
 */
function createWrappingSlot() {
  const world = createWorld();
  const storage = register(world, archetype([Position]));
  const held = spawn(storage);
  let occupant = held;
  for (let i = 1; i < SLOT_GENERATIONS; i++) {
    despawn(storage, occupant);
    occupant = spawn(storage);
  }
  return { held, occupant, storage, world };
}

type WrappingSlot = ReturnType<typeof createWrappingSlot>;

/** {@link createWrappingSlot} with the slot freed, so no entity exists for `held`. */
function createWrappedFreeSlot(): WrappingSlot {
  const fixture = createWrappingSlot();
  despawn(fixture.storage, fixture.occupant);
  return fixture;
}

interface SlotCase {
  readonly label: string;
  readonly run: (fixture: WrappingSlot) => void;
}

describe("an id whose slot is free after the generation wraps", () => {
  it.each<SlotCase>([
    {
      label: "despawn",
      run: ({ occupant, storage }) => {
        despawn(storage, occupant);
      },
    },
    {
      label: "despawnMany with ids",
      run: ({ occupant, storage }) => {
        despawnMany(storage, [occupant]);
      },
    },
    {
      label: "despawnMany over a storage",
      run: ({ storage }) => {
        despawnMany(storage);
      },
    },
  ])("is not alive once $label frees the slot", ({ run }) => {
    const fixture = createWrappingSlot();

    run(fixture);

    expect(alive(fixture.world, fixture.held)).toBe(false);
  });

  it("is reissued, alive, when spawnMany takes the slot", () => {
    const { held, storage } = createWrappedFreeSlot();

    const [reissued] = spawnMany(storage, 1);

    expect(reissued).toBe(held);
    expect(alive(storage, held)).toBe(true);
  });
});
