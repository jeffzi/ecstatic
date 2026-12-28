import { describe, expect, it } from "vitest";

import { MAX_INDEX, OVERFLOW_MSG } from "../../../src/ecstatic/entity-id.js";
import {
  archetype,
  components,
  createWorld,
  despawn,
  type EntityId,
  get,
  getSources,
  getTarget,
  has,
  register,
  relation,
  spawn,
  spawnMany,
  type Storage,
} from "../../../src/ecstatic/index.js";
import { despawnOnRead } from "../fixtures.js";

const { SpawnTestPosition: Position } = components({
  SpawnTestPosition: { x: 0, y: 0 },
});
const { SpawnTestHealth: Health } = components({
  SpawnTestHealth: { hp: 100, maxHp: 100 },
});

describe("spawn", () => {
  it("fills fields with the component defaults", () => {
    const world = createWorld();
    const Arch = archetype([Position, Health]);
    const storage = register(world, Arch);

    const id = spawn(storage);

    expect(get(storage, id, Health.hp)).toBe(100);
    expect(get(storage, id, Health.maxHp)).toBe(100);
  });

  it("applies overrides to default values", () => {
    const world = createWorld();
    const Arch = archetype([Position, Health]);
    const storage = register(world, Arch);

    const id = spawn(storage, {
      SpawnTestPosition: { x: 42 },
      SpawnTestHealth: { hp: 50 },
    });

    expect(get(storage, id, Position.x)).toBe(42);
    expect(get(storage, id, Health.hp)).toBe(50);
    expect(get(storage, id, Health.maxHp)).toBe(100);
  });

  it("keeps the defaults of the fields and components the overrides omit", () => {
    const world = createWorld();
    const storage = register(world, archetype([Position, Health]));

    const id = spawn(storage, { SpawnTestPosition: { x: 42 } });

    expect(get(storage, id, Position.x)).toBe(42);
    expect(get(storage, id, Position.y)).toBe(0);
    expect(get(storage, id, Health.hp)).toBe(100);
    expect(get(storage, id, Health.maxHp)).toBe(100);
  });

  it("errors when a required component is overridden with false", () => {
    const world = createWorld();
    const Arch = archetype([Position]);
    const storage = register(world, Arch);

    expect(() => {
      // @ts-expect-error `false` on a required component is rejected at the type level too
      spawn(storage, { SpawnTestPosition: false });
    }).toThrow("SpawnTestPosition");
  });

  it("treats a true override on a required component as defaults", () => {
    const world = createWorld();
    const Arch = archetype([Position]);
    const storage = register(world, Arch);

    const id = spawn(storage, { SpawnTestPosition: true });

    expect(get(storage, id, Position.x)).toBe(0);
  });

  it("returns unique IDs for multiple spawns", () => {
    const world = createWorld();
    const Arch = archetype([Position]);
    const storage = register(world, Arch);

    const id1 = spawn(storage);
    const id2 = spawn(storage);
    const id3 = spawn(storage);

    expect(id1).not.toBe(id2);
    expect(id2).not.toBe(id3);
    expect(id1).not.toBe(id3);
    expect(storage.n).toBe(3);
  });

  describe("growth", () => {
    it.each([
      { limit: "the storage's initial capacity of 8", count: 10 },
      { limit: "the world's initial capacity of 256", count: 300 },
    ])("keeps every row readable when spawning past $limit", ({ count }) => {
      const world = createWorld();
      const storage = register(world, archetype([Position]));

      // Starts at 1, so that no row holds the field's default.
      const values = Array.from({ length: count }, (_, i) => i + 1);
      const ids = values.map((x) => spawn(storage, { SpawnTestPosition: { x } }));

      expect(ids.map((id) => get(storage, id, Position.x))).toStrictEqual(values);
    });

    it("writes a required field override whose getter grows the storage, reading it once", () => {
      const world = createWorld();
      const storage = register(world, archetype([Position]));
      let reads = 0;
      const position = {
        get x(): number {
          reads += 1;
          spawnMany(storage, 16);
          return 42;
        },
      };

      const id = spawn(storage, { SpawnTestPosition: position });

      expect(get(storage, id, Position.x)).toBe(42);
      expect(reads).toBe(1);
    });
  });
});

describe("override getters", () => {
  it("writes an override getter value that despawns an earlier sibling to the spawned row", () => {
    const { SpawnTestStunned: Stunned } = components({ SpawnTestStunned: {} });
    const world = createWorld();
    const storage = register(world, archetype([Position], [Stunned]));
    const sibling = spawn(storage);
    const position = despawnOnRead(storage, sibling, "x", 42);

    const id = spawn(storage, { SpawnTestPosition: position, SpawnTestStunned: true });

    expect(get(storage, id, Position.x)).toBe(42);
    expect(has(storage, id, Stunned)).toBe(true);
  });
});

describe("nested spawn in a relation value getter", () => {
  it("gives each entity its own component and relation values", () => {
    const First = relation("SpawnNested_First", [], { weight: 0 });
    const Second = relation("SpawnNested_Second", [], { weight: 0 });
    const world = createWorld();
    const storage = register(world, archetype([Position, First, Second]));
    const target = spawn(register(world, archetype([Position])));
    const inner: EntityId[] = [];

    const outer = spawn(storage, {
      SpawnTestPosition: { x: 1 },
      SpawnNested_First: {
        target,
        get weight(): number {
          inner.push(
            spawn(storage, {
              SpawnTestPosition: { x: 10 },
              SpawnNested_First: { target, weight: 20 },
              SpawnNested_Second: { target, weight: 30 },
            }),
          );
          return 2;
        },
      },
      SpawnNested_Second: { target, weight: 3 },
    });

    const valuesOf = (id: EntityId): (number | undefined)[] => [
      get(storage, id, Position.x),
      get(storage, id, First.weight),
      get(storage, id, Second.weight),
    ];

    expect(valuesOf(outer)).toStrictEqual([1, 2, 3]);
    expect(inner.map((id) => valuesOf(id))).toStrictEqual([[10, 20, 30]]);
  });
});

describe("a relation value getter that despawns another relation's target", () => {
  it("throws and spawns nothing #checked", () => {
    const First = relation("SpawnStale_First");
    const Second = relation("SpawnStale_Second", [], { weight: 0 });
    const world = createWorld();
    const storage = register(world, archetype([Position, First, Second]));
    const targets = register(world, archetype([Position]));
    const first = spawn(targets);
    const second = spawn(targets);

    expect(() => {
      spawn(storage, {
        SpawnStale_First: { target: first },
        SpawnStale_Second: {
          target: second,
          get weight(): number {
            despawn(targets, first);
            return 1;
          },
        },
      });
    }).toThrow("SpawnStale_First");
    expect(storage.n).toBe(0);
    expect(getSources(world, Second, second)).toStrictEqual([]);
  });
});

describe("required relation override", () => {
  /** Builds a storage with a required relation and an override whose `target` names a live entity on its first read only. */
  function createReadOnceOwner() {
    const Owner = relation("SpawnReadOnceReq_Owner");
    const world = createWorld();
    const storage = register(world, archetype([Position, Owner]));
    const target = spawn(register(world, archetype([Position])));
    const counter = { reads: 0 };
    const owner = {
      get target(): EntityId {
        counter.reads += 1;
        // @ts-expect-error the types reject an undefined target; the getter returns one after its first read to catch a second read
        return counter.reads === 1 ? target : undefined;
      },
    };
    return { Owner, world, storage, target, counter, owner };
  }

  type ReadOnceOwner = ReturnType<typeof createReadOnceOwner>;

  it.each([
    {
      api: "spawn",
      act: ({ storage, owner }: ReadOnceOwner): EntityId[] => [
        spawn(storage, { SpawnReadOnceReq_Owner: owner }),
      ],
    },
    {
      api: "spawnMany",
      act: ({ storage, owner }: ReadOnceOwner): EntityId[] =>
        spawnMany(storage, 2, { SpawnReadOnceReq_Owner: owner }),
    },
  ])(
    "$api birth-links to the target its override held on the single read of `target`",
    ({ act }) => {
      const fixture = createReadOnceOwner();
      const { Owner, world, storage, target, counter } = fixture;

      const ids = act(fixture);

      expect(ids.map((id) => get(storage, id, Owner.target))).toStrictEqual(ids.map(() => target));
      expect(getSources(world, Owner, target)).toStrictEqual(ids);
      expect(counter.reads).toBe(1);
    },
  );
});

describe("hard limits", () => {
  describe("when an override getter uses up the remaining capacity", () => {
    const FillRel = relation("SpawnFill_Rel", [], { weight: 0 });

    /** Builds a world with `free` unused slots, a storage holding one resident, and a `fill` that takes a slot. */
    function createNearlyFullWorld(free: number) {
      const world = createWorld();
      const storage = register(world, archetype([Position], [Health, FillRel]));
      const resident = spawn(storage, { SpawnTestPosition: { x: 7 } });
      const filler = register(world, archetype([]));
      // Skips the slots in between instead of filling the full entity range.
      world.nextIndex = MAX_INDEX - free;
      const fill = (): number => {
        spawn(filler);
        return 42;
      };
      return { storage, resident, fill };
    }

    type NearlyFullWorld = ReturnType<typeof createNearlyFullWorld>;

    const overrideCases = [
      {
        kind: "required component",
        build: ({ fill }: NearlyFullWorld) => ({
          SpawnTestPosition: {
            get x(): number {
              return fill();
            },
          },
        }),
      },
      {
        kind: "optional component",
        build: ({ fill }: NearlyFullWorld) => ({
          SpawnTestHealth: {
            get hp(): number {
              return fill();
            },
          },
        }),
      },
      {
        kind: "relation",
        build: ({ fill, resident }: NearlyFullWorld) => ({
          SpawnFill_Rel: {
            target: resident,
            get weight(): number {
              return fill();
            },
          },
        }),
      },
    ];

    it.each(overrideCases)("$kind: spawn throws and adds no row", ({ build }) => {
      const fixture = createNearlyFullWorld(1);
      const { storage, resident } = fixture;

      expect(() => spawn(storage, build(fixture))).toThrow(OVERFLOW_MSG);
      expect(storage.n).toBe(1);
      expect(get(storage, resident, Position.x)).toBe(7);
    });

    it.each(overrideCases)("$kind: spawnMany throws and adds no row", ({ build }) => {
      const fixture = createNearlyFullWorld(2);
      const { storage, resident } = fixture;

      expect(() => spawnMany(storage, 2, build(fixture))).toThrow(OVERFLOW_MSG);
      expect(storage.n).toBe(1);
      expect(get(storage, resident, Position.x)).toBe(7);
    });
  });

  describe("when the spawn carries a relation override", () => {
    const Owner = relation("SpawnOverflow_Owner");

    /** A world at the index ceiling with no free slot, holding a live target and an entity to free later. */
    function createFullWorld() {
      const world = createWorld();
      const target = spawn(register(world, archetype([Position])));
      const spare = spawn(register(world, archetype([Health])));
      world.nextIndex = MAX_INDEX;
      return { world, target, spare };
    }

    it("throws the overflow error without reading the override", () => {
      const { world, target } = createFullWorld();
      const storage = register(world, archetype([Position, Owner]));
      let reads = 0;
      const overrides = {
        get SpawnOverflow_Owner(): { target: EntityId } {
          reads += 1;
          return { target };
        },
      };

      expect(() => spawn(storage, overrides)).toThrow(OVERFLOW_MSG);
      expect(reads).toBe(0);
    });

    it.each([
      { kind: "required", arch: archetype([Position, Owner]) },
      { kind: "optional", arch: archetype([Position], [Owner]) },
    ])(
      "$kind relation: links a later spawn to its target once a slot is free again",
      ({ arch }) => {
        const { world, target, spare } = createFullWorld();
        const storage: Storage = register(world, arch);

        expect(() => spawn(storage, { SpawnOverflow_Owner: { target } })).toThrow(OVERFLOW_MSG);
        despawn(world, spare);

        const id = spawn(storage, { SpawnOverflow_Owner: { target } });

        expect(getTarget(world, id, Owner)).toBe(target);
        expect(getSources(world, Owner, target)).toStrictEqual([id]);
      },
    );
  });
});
