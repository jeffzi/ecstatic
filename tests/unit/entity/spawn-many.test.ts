import { assert, describe, expect, it } from "vitest";

import { MAX_INDEX } from "../../../src/ecstatic/entity-id.js";
import {
  alive,
  archetype,
  components,
  despawn,
  type EntityId,
  get,
  spawnMany,
} from "../../../src/ecstatic/index.js";
import { createWorld, register } from "../../../src/ecstatic/world.js";

const { SpawnManyTestPosition: Position } = components({
  SpawnManyTestPosition: { x: 0, y: 0 },
});

const { SpawnManyTestShield: Shield } = components({
  SpawnManyTestShield: { hp: 50, defense: 10 },
});

describe("spawnMany", () => {
  it.each([{ count: 0 }, { count: 3 }])(
    "returns array of $count EntityId values with all alive",
    ({ count }) => {
      const world = createWorld();
      const Arch = archetype([Position]);
      const storage = register(world, Arch);

      const ids = spawnMany(storage, count);

      expect(ids).toHaveLength(count);
      for (const id of ids) {
        expect(alive(storage, id)).toBe(true);
      }
    },
  );

  it("initializes required component fields with their defaults for each spawned entity", () => {
    const world = createWorld();
    const storage = register(world, archetype([Shield]));

    const ids = spawnMany(storage, 2);

    for (const id of ids) {
      expect(get(storage, id, Shield.hp)).toBe(50);
      expect(get(storage, id, Shield.defense)).toBe(10);
    }
  });

  describe("with overrides", () => {
    it("writes partial override while keeping defaults for unspecified fields", () => {
      const world = createWorld();
      const Arch = archetype([Position, Shield]);
      const storage = register(world, Arch);

      spawnMany(storage, 2, {
        SpawnManyTestShield: { hp: 75 },
      });

      const shield = storage.columns.get(Shield);

      assert(shield != null);
      for (let i = 0; i < 2; i++) {
        expect(shield["hp"]?.[i]).toBe(75);
        expect(shield["defense"]?.[i]).toBe(10);
      }
    });
  });

  describe("freelist drain and generational ID correctness", () => {
    it("produces no aliasing: all returned IDs are distinct and alive", () => {
      const world = createWorld();
      const Arch = archetype([Position]);
      const storage = register(world, Arch);

      // Despawn some entities to seed the freelist
      const old1 = spawnMany(storage, 1)[0];
      assert(old1 != null);
      const old2 = spawnMany(storage, 1)[0];
      assert(old2 != null);
      spawnMany(storage, 1); // retained entity — keeps archetype non-empty
      despawn(storage, old1);
      despawn(storage, old2);

      const newIds = spawnMany(storage, 4);

      for (const id of newIds) {
        expect(alive(storage, id)).toBe(true);
      }

      const seen = new Set<number>();
      for (const id of newIds) {
        expect(seen.has(id)).toBe(false);
        seen.add(id);
      }
    });
  });

  it.each([{ count: -1 }, { count: 1.5 }, { count: Number.NaN }])(
    "throws on a count of $count and leaves the storage's rows alone",
    ({ count }) => {
      const storage = register(createWorld(), archetype([Position]));
      const resident = spawnMany(storage, 1, { SpawnManyTestPosition: { x: 7 } })[0];
      assert(resident != null);

      expect(() => {
        spawnMany(storage, count, { SpawnManyTestPosition: { x: 42 } });
      }).toThrow(String(count));
      expect(storage.n).toBe(1);
      expect(get(storage, resident, Position.x)).toBe(7);
    },
  );

  it("returns truncated out buffer when count is 0", () => {
    const world = createWorld();
    const Arch = archetype([Position]);
    const storage = register(world, Arch);
    const buf = spawnMany(storage, 3);
    expect(buf).toHaveLength(3);

    const result = spawnMany(storage, 0, buf);

    expect(result).toBe(buf);
    expect(result).toHaveLength(0);
  });

  it("keeps the values of every row when spawning beyond the initial capacity", () => {
    const world = createWorld();
    const storage = register(world, archetype([Position]));

    const ids = spawnMany(storage, 20, { SpawnManyTestPosition: { x: 42 } });

    expect(ids.map((id) => get(storage, id, Position.x))).toStrictEqual(
      Array.from({ length: 20 }, () => 42),
    );
  });

  describe("3-arg out form", () => {
    it("writes spawned ids into an empty out buffer", () => {
      const world = createWorld();
      const Arch = archetype([Position]);
      const storage = register(world, Arch);
      const buf: EntityId[] = [];

      const result = spawnMany(storage, 3, buf);

      expect(result).toHaveLength(3);
      expect(result).toBe(buf);
      for (const id of result) {
        expect(alive(storage, id)).toBe(true);
      }
    });

    it("clears tail when out buffer is larger than count", () => {
      const world = createWorld();
      const Arch = archetype([Position]);
      const storage = register(world, Arch);

      const buf = spawnMany(storage, 5);
      expect(buf).toHaveLength(5);

      // Now spawn only 2 into the same buffer — tail (indices 2-4) must be cleared
      const result = spawnMany(storage, 2, buf);

      expect(result).toBe(buf);

      const bufId0 = buf[0];
      assert(bufId0 != null);
      const bufId1 = buf[1];
      assert(bufId1 != null);
      expect(alive(storage, bufId0)).toBe(true);
      expect(alive(storage, bufId1)).toBe(true);

      expect(buf).toHaveLength(2);
    });

    it("4-arg form works with overrides and out", () => {
      const world = createWorld();
      const Arch = archetype([Position, Shield]);
      const storage = register(world, Arch);
      const buf: EntityId[] = [];

      spawnMany(storage, 2, { [Position.__ecstatic_name]: { x: 99 } }, buf);

      expect(buf.map((id) => get(storage, id, Position.x))).toStrictEqual([99, 99]);
    });
  });

  describe("spawn range overflow", () => {
    it("freelist-only near ceiling succeeds: reusing slots does not trigger the overflow guard", () => {
      const world = createWorld();
      const Arch = archetype([Position]);
      const storage = register(world, Arch);

      // Build a 2-slot freelist by spawning then despawning 2 entities.
      const tmp1 = spawnMany(storage, 1)[0];
      assert(tmp1 != null);
      const tmp2 = spawnMany(storage, 1)[0];
      assert(tmp2 != null);
      despawn(storage, tmp1);
      despawn(storage, tmp2);

      // Now push nextIndex to the ceiling — freelist reuse must still succeed.
      world.nextIndex = MAX_INDEX;

      // spawn 2 — fits entirely in the freelist.
      expect(() => {
        spawnMany(storage, 2);
      }).not.toThrow();
      expect(storage.n).toBe(2);
    });

    it("mixed batch overflow rejected: freelist has 1 slot, fresh demand overflows, world unchanged", () => {
      const world = createWorld();
      const Arch = archetype([Position]);
      const storage = register(world, Arch);

      // Build a 1-slot freelist.
      const tmp = spawnMany(storage, 1)[0];
      assert(tmp != null);
      despawn(storage, tmp);

      // Simulate nextIndex one step below the ceiling: 1 fresh slot is possible, but 2 are not.
      world.nextIndex = MAX_INDEX - 1;

      const beforeN = storage.n;
      const beforeNextIndex = world.nextIndex;
      const beforeFreeHead = world.freeHead;

      // spawn 3 — freelist covers 1, needs 2 fresh → overflows.
      expect(() => {
        spawnMany(storage, 3);
      }).toThrow("entity index overflow");

      expect(storage.n).toBe(beforeN);
      expect(world.nextIndex).toBe(beforeNextIndex);
      expect(world.freeHead).toBe(beforeFreeHead);
    });

    it("mixed batch that fits succeeds: freelist has 1 slot, 2 fresh needed, nextIndex allows it", () => {
      const world = createWorld();
      const Arch = archetype([Position]);
      const storage = register(world, Arch);

      // Build a 1-slot freelist.
      const tmp = spawnMany(storage, 1)[0];
      assert(tmp != null);
      despawn(storage, tmp);

      // Place nextIndex two steps below the ceiling: 2 fresh slots fit.
      world.nextIndex = MAX_INDEX - 2;

      // spawn 3 — freelist covers 1, needs 2 fresh → fits.
      expect(() => {
        spawnMany(storage, 3);
      }).not.toThrow();
      expect(storage.n).toBe(3);
    });
  });
});
