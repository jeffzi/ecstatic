import { describe, expect, it } from "vitest";

import { entityIndex, MAX_GEN } from "../../../src/ecstatic/entity-id.js";
import { ERROR_STALE_ENTITY_ID } from "../../../src/ecstatic/entity/resolve.js";
import {
  alive,
  archetype,
  components,
  createWorld,
  despawn,
  type EntityId,
  get,
  has,
  register,
  spawn,
} from "../../../src/ecstatic/index.js";

const { AliveTestPosition: Position } = components({
  AliveTestPosition: { x: 0, y: 0 },
});
const { AliveTestHealth: Health } = components({
  AliveTestHealth: { hp: 100, maxHp: 100 },
});

describe("alive", () => {
  it("alive works across storages in the same world", () => {
    const world = createWorld();
    const Arch1 = archetype([Position]);
    const Arch2 = archetype([Health]);

    const storage1 = register(world, Arch1);
    const storage2 = register(world, Arch2);

    const id = spawn(storage1);

    expect(alive(storage2, id)).toBe(true);
  });

  it("returns false for a stale ID after index reuse", () => {
    const world = createWorld();
    const storage = register(world, archetype([Position]));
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

    expect(() => has(storage, ZERO, Health)).toThrow(ERROR_STALE_ENTITY_ID);
    expect(() => get(storage, ZERO, Position.x)).toThrow(ERROR_STALE_ENTITY_ID);
  });

  it("leaves the first entity's id at generation 1 of slot 0", () => {
    const storage = register(createWorld(), archetype([Position]));

    expect(spawn(storage)).toBe(1048576);
  });
});
