import { describe, expect, it } from "vitest";

import { MAX_GEN } from "../../../src/ecstatic/entity-id.js";
import {
  alive,
  archetype,
  components,
  despawn,
  type EntityId,
  get,
  has,
  spawn,
} from "../../../src/ecstatic/index.js";
import { createWorld, register } from "../../../src/ecstatic/world.js";

const { AliveTestPosition: Position } = components({
  AliveTestPosition: { x: 0, y: 0 },
});
const { AliveTestHealth: Health } = components({
  AliveTestHealth: { hp: 100, maxHp: 100 },
});

describe("alive", () => {
  it("the same numeric ID can be alive in two worlds", () => {
    const world1 = createWorld();
    const world2 = createWorld();
    const Arch = archetype([Health]);

    const storage1 = register(world1, Arch);
    const storage2 = register(world2, Arch);

    const id1 = spawn(storage1);
    const id2 = spawn(storage2);

    expect(id1).toBe(id2);
    expect(alive(storage1, id1)).toBe(true);
    expect(alive(storage2, id1)).toBe(true);
  });

  it("alive works across storages in the same world", () => {
    const world = createWorld();
    const Arch1 = archetype([Position]);
    const Arch2 = archetype([Health]);

    const storage1 = register(world, Arch1);
    const storage2 = register(world, Arch2);

    const id = spawn(storage1);

    expect(alive(storage1, id)).toBe(true);
    expect(alive(storage2, id)).toBe(true);
  });

  it("returns false for never-allocated entity IDs", () => {
    const world = createWorld();
    const Arch = archetype([Position]);
    const storage = register(world, Arch);

    // Slot 999999 is past the generation table, so the lookup finds no entry to match.
    // Cast fabricates an invalid branded ID on purpose
    const neverAllocatedId = 999999 as EntityId;
    expect(alive(storage, neverAllocatedId)).toBe(false);
  });
});

describe("the ids a free slot has held", () => {
  /** Despawn count that takes a slot through every generation, then a few more. */
  const DESPAWNS = MAX_GEN + 4;

  it("are all dead after each despawn, past the generation wrap", () => {
    const world = createWorld();
    const storage = register(world, archetype([Position]));
    const held = new Set<EntityId>();
    const aliveWhileFree: { despawns: number; id: EntityId }[] = [];

    for (let despawns = 1; despawns <= DESPAWNS; despawns++) {
      const occupant = spawn(storage);
      held.add(occupant);
      despawn(storage, occupant);
      for (const id of held) {
        if (alive(world, id)) aliveWhileFree.push({ despawns, id });
      }
    }

    expect(aliveWhileFree).toStrictEqual([]);
  });

  it("are a no-op to despawn past the generation wrap", () => {
    const world = createWorld();
    const storage = register(world, archetype([Position]));
    const bystander = spawn(storage, { AliveTestPosition: { x: 7 } });
    const held: EntityId[] = [];
    for (let despawns = 1; despawns <= DESPAWNS; despawns++) {
      const occupant = spawn(storage);
      held.push(occupant);
      despawn(storage, occupant);
    }

    expect(() => {
      for (const id of held) despawn(storage, id);
    }).not.toThrow();
    expect(storage.n).toBe(1);
    expect(get(storage, bystander, Position.x)).toBe(7);
  });
});

describe("id 0 before the first spawn", () => {
  // No slot ever issues id 0: the cast fabricates the value of an unset id.
  const ZERO = 0 as EntityId;

  it("is not alive", () => {
    const world = createWorld();
    register(world, archetype([Position]));

    expect(alive(world, ZERO)).toBe(false);
  });

  it("is a no-op to despawn", () => {
    const world = createWorld();
    const storage = register(world, archetype([Position]));

    expect(() => {
      despawn(storage, ZERO);
    }).not.toThrow();
    expect(storage.n).toBe(0);
  });

  it("is stale to has and get #checked", () => {
    const world = createWorld();
    const storage = register(world, archetype([Position], [Health]));

    expect(() => has(storage, ZERO, Health)).toThrow("stale entity ID");
    expect(() => get(storage, ZERO, Position.x)).toThrow("stale entity ID");
  });

  it("leaves the first entity's id at generation 1 of slot 0", () => {
    const storage = register(createWorld(), archetype([Position]));

    expect(spawn(storage)).toBe(1048576);
  });
});
