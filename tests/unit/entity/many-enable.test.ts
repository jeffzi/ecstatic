import { assert, describe, expect, it } from "vitest";

import { ERROR_DISABLE_MANY_EMPTY, ERROR_STALE_ENTITY_ID } from "../../../src/ecstatic/errors.js";
import {
  type EntityId,
  alive,
  archetype,
  components,
  createWorld,
  despawn,
  disableMany,
  each,
  enable,
  enableMany,
  get,
  has,
  ref,
  register,
  spawn,
  spawnMany,
} from "../../../src/ecstatic/index.js";
import { Alpha, Beta, createParityStorage } from "../fixtures.js";

const { ManyPosition: Position } = components({ ManyPosition: { x: 0, y: 0 } });
const { ManyShield: Shield } = components({ ManyShield: { hp: 50, defense: 10 } });
const { ManyStunned: Stunned } = components({ ManyStunned: {} });
const { ManyOnFire: OnFire } = components({ ManyOnFire: {} });

/** A world and its storage of positions with an optional shield and two optional tags. */
function createStorage() {
  const world = createWorld();
  const storage = register(world, archetype([Position], [Shield, Stunned, OnFire]));
  return { world, storage };
}

type ManyStorage = ReturnType<typeof createStorage>["storage"];

describe("enableMany with ids", () => {
  it("enables optional tag on listed entities, leaves unlisted unchanged", () => {
    const { storage } = createStorage();
    const idA = spawn(storage);
    const idB = spawn(storage);
    const idC = spawn(storage);

    enableMany(storage, [idA, idB], { ManyStunned: true });

    expect(has(storage, idA, Stunned)).toBe(true);
    expect(has(storage, idB, Stunned)).toBe(true);
    expect(has(storage, idC, Stunned)).toBe(false);
  });

  it("enables multiple components in one call", () => {
    const { storage } = createStorage();
    const id = spawn(storage);

    enableMany(storage, [id], { ManyStunned: true, ManyShield: { hp: 75 } });

    expect(has(storage, id, [Stunned, Shield])).toBe(true);
    expect(get(storage, id, Shield.hp)).toBe(75);
  });

  it("filters false entries at resolve time", () => {
    const { storage } = createStorage();
    const id = spawn(storage);

    enableMany(storage, [id], { ManyStunned: true, ManyOnFire: false });

    expect(has(storage, id, Stunned)).toBe(true);
    expect(has(storage, id, OnFire)).toBe(false);
  });

  it("resumes initialized entities and initializes fresh ones per-entity", () => {
    const { storage } = createStorage();
    const idA = spawn(storage);
    const idB = spawn(storage);

    enable(storage, idA, Shield, { hp: 75 });
    disableMany(storage, [idA], [Shield]);

    enableMany(storage, [idA, idB], { ManyShield: true });

    expect(get(storage, idA, Shield.hp)).toBe(75);
    expect(get(storage, idB, Shield.hp)).toBe(50);
  });

  it("keeps the component enabled when called twice", () => {
    const { storage } = createStorage();
    const id = spawn(storage);

    enableMany(storage, [id], { ManyStunned: true });
    enableMany(storage, [id], { ManyStunned: true });

    expect(has(storage, id, Stunned)).toBe(true);
  });

  it("errors on a stale entity ID with zero rows changed #checked", () => {
    const { storage } = createStorage();
    const idA = spawn(storage);
    const idB = spawn(storage);
    despawn(storage, idB);

    expect(() => {
      enableMany(storage, [idA, idB], { ManyStunned: true });
    }).toThrow(ERROR_STALE_ENTITY_ID);
    expect(has(storage, idA, Stunned)).toBe(false);
  });

  it("errors on a stale entity ID before writing values to the live ones #checked", () => {
    const { storage } = createStorage();
    const live = spawn(storage);
    const stale = spawn(storage);
    despawn(storage, stale);

    expect(() => {
      enableMany(storage, [live, stale], { ManyShield: { hp: 75 } });
    }).toThrow(ERROR_STALE_ENTITY_ID);

    expect(has(storage, live, Shield)).toBe(false);
    // Enabling without values shows what the disabled component holds.
    enable(storage, live, Shield);
    expect(get(storage, live, Shield.hp)).toBe(50);
  });

  it("errors on an unknown component name with zero rows changed", () => {
    const { storage } = createStorage();
    const id = spawn(storage);

    expect(() => {
      // @ts-expect-error Nope is not on this archetype — runtime validates too
      enableMany(storage, [id], { ManyStunned: true, Nope: true });
    }).toThrow("Nope");
    expect(has(storage, id, Stunned)).toBe(false);
  });

  it("errors on a non-optional component in overrides with zero rows changed", () => {
    const { storage } = createStorage();
    const id = spawn(storage);

    expect(() => {
      // @ts-expect-error Position is required, not optional — runtime validates too
      enableMany(storage, [id], { ManyStunned: true, ManyPosition: true });
    }).toThrow("ManyPosition");
    expect(has(storage, id, Stunned)).toBe(false);
  });
});

describe("enableMany values reads", () => {
  it("writes a getter value that grows the storage to every row, reading it once per row", () => {
    const { storage } = createStorage();
    const idA = spawn(storage);
    const idB = spawn(storage);
    let reads = 0;
    const values = {
      get hp(): number {
        reads += 1;
        spawnMany(storage, 16);
        return 75;
      },
    };

    enableMany(storage, [idA, idB], { ManyShield: values });

    expect(get(storage, idA, Shield.hp)).toBe(75);
    expect(get(storage, idB, Shield.hp)).toBe(75);
    expect(reads).toBe(2);
  });

  it("writes a getter value that despawns a sibling before a later listed id to that id's moved row", () => {
    const { storage } = createStorage();
    const idA = spawn(storage);
    const sibling = spawn(storage);
    const idB = spawn(storage);
    const values = {
      get hp(): number {
        if (alive(storage, sibling)) {
          despawn(storage, sibling);
        }
        return 75;
      },
    };

    enableMany(storage, [idA, idB], { ManyShield: values });

    expect(get(storage, idA, Shield.hp)).toBe(75);
    expect(get(storage, idB, Shield.hp)).toBe(75);
  });

  it("writes a getter value that grows the storage to every existing row in the all-rows form", () => {
    const { storage } = createStorage();
    const idA = spawn(storage);
    const idB = spawn(storage);
    let reads = 0;
    const values = {
      get hp(): number {
        reads += 1;
        spawnMany(storage, 16);
        return 75;
      },
    };

    enableMany(storage, { ManyShield: values });

    expect(get(storage, idA, Shield.hp)).toBe(75);
    expect(get(storage, idB, Shield.hp)).toBe(75);
    expect(reads).toBe(2);
  });

  it("enables no row when reading a value for a later one throws", () => {
    const { storage } = createStorage();
    const ids = [spawn(storage), spawn(storage)];
    const visited: number[] = [];
    const visitShielded = () => {
      each(storage, { all: [Shield] }, (e) => {
        visited.push(e.id);
      });
    };
    visitShielded();
    let reads = 0;
    const values = {
      get hp(): number {
        reads += 1;
        if (reads === 2) throw new Error("banana");
        return 75;
      },
    };

    expect(() => {
      enableMany(storage, ids, { ManyShield: values });
    }).toThrow("banana");
    visitShielded();
    expect(ids.map((id) => has(storage, id, Shield))).toStrictEqual([false, false]);
    expect(visited).toStrictEqual([]);
  });

  it("keeps a component enabled when values are written to it again", () => {
    const { storage } = createStorage();
    const id = spawn(storage, { ManyShield: true });

    enableMany(storage, [id], { ManyShield: { hp: 75 } });

    expect(has(storage, id, Shield)).toBe(true);
  });

  it("keeps the current value of an absent or undefined field", () => {
    const { storage } = createStorage();
    const id = spawn(storage);
    enable(storage, id, Shield, { hp: 75, defense: 5 });
    disableMany(storage, [id], [Shield]);

    // @ts-expect-error the types reject an explicit undefined; JavaScript callers can still pass one
    enableMany(storage, [id], { ManyShield: { hp: undefined } });

    expect(get(storage, id, Shield.hp)).toBe(75);
    expect(get(storage, id, Shield.defense)).toBe(5);
  });
});

describe("enableMany when reading a value changes the storage", () => {
  const { ManyWard: Ward } = components({
    ManyWard: { hp: 50, effect: ref<{ charges: number }>() },
  });

  /** A storage of positions with an optional ward. */
  function createWardStorage() {
    const world = createWorld();
    return register(world, archetype([Position], [Ward]));
  }

  type WardStorage = ReturnType<typeof createWardStorage>;

  /** Ids a filtered `each()` visits. */
  function wardedIds(storage: WardStorage): Set<number> {
    const visited = new Set<number>();
    each(storage, { all: [Ward] }, (e) => {
      visited.add(e.id);
    });
    return visited;
  }

  const EFFECT = { charges: 1 };

  /** Values whose `effect` getter, the first field read, calls `run` on its nth read. */
  function wardValuesRunning(onNthRead: number, run: () => void) {
    let reads = 0;
    return {
      get effect(): typeof EFFECT {
        reads += 1;
        if (reads === onNthRead) run();
        return EFFECT;
      },
      hp: 75,
    };
  }

  it.each([
    { victim: "an id already written", onNthRead: 3, victimIndex: 1 },
    { victim: "the id being written", onNthRead: 1, victimIndex: 0 },
    { victim: "an id not yet written", onNthRead: 1, victimIndex: 2 },
  ])(
    "ids form errors with no component enabled when a read despawns $victim #checked",
    ({ onNthRead, victimIndex }) => {
      const storage = createWardStorage();
      const ids = spawnMany(storage, 4);
      const victim = ids[victimIndex];
      assert(victim != null);
      wardedIds(storage);
      const values = wardValuesRunning(onNthRead, () => {
        despawn(storage, victim);
      });

      expect(() => {
        enableMany(storage, ids, { ManyWard: values });
      }).toThrow(ERROR_STALE_ENTITY_ID);

      const survivors = ids.filter((id) => id !== victim);
      expect(survivors.map((id) => has(storage, id, Ward))).toStrictEqual([false, false, false]);
      expect(wardedIds(storage)).toStrictEqual(new Set());
    },
  );

  it.each([
    { victim: "an entity already written", onNthRead: 2, victimIndex: 0 },
    { victim: "the entity being written", onNthRead: 1, victimIndex: 0 },
    { victim: "an entity not yet written", onNthRead: 1, victimIndex: 1 },
    { victim: "the last row while writing it", onNthRead: 4, victimIndex: 3 },
  ])(
    "all-rows form enables every survivor when a read despawns $victim",
    ({ onNthRead, victimIndex }) => {
      const storage = createWardStorage();
      const ids = spawnMany(storage, 4);
      const victim = ids[victimIndex];
      assert(victim != null);
      wardedIds(storage);
      const values = wardValuesRunning(onNthRead, () => {
        despawn(storage, victim);
      });

      enableMany(storage, { ManyWard: values });

      const survivors = ids.filter((id) => id !== victim);

      expect(survivors.map((id) => get(storage, id, Ward.hp))).toStrictEqual([75, 75, 75]);
      expect(survivors.map((id) => get(storage, id, Ward.effect))).toStrictEqual([
        EFFECT,
        EFFECT,
        EFFECT,
      ]);
      expect(survivors.map((id) => has(storage, id, Ward))).toStrictEqual([true, true, true]);
      expect(wardedIds(storage)).toStrictEqual(new Set(survivors));
    },
  );

  it.each([
    { victim: "the entity being written", onNthRead: 1, victimIndex: 0 },
    { victim: "the last row while writing it", onNthRead: 3, victimIndex: 2 },
  ])(
    "all-rows form leaves no value in a freed row when a read despawns $victim",
    ({ onNthRead, victimIndex }) => {
      const storage = createWardStorage();
      const ids = spawnMany(storage, 4);
      const victim = ids[victimIndex];
      const [, , , last] = ids;
      assert(victim != null && last != null);
      // A second free slot: the victim's sparse entry then names the other freed row.
      despawn(storage, last);
      const values = wardValuesRunning(onNthRead, () => {
        despawn(storage, victim);
      });

      enableMany(storage, { ManyWard: values });

      const newcomers = spawnMany(storage, 2);

      expect(newcomers.map((id) => has(storage, id, Ward))).toStrictEqual([false, false]);
      // Enabling without values shows what the disabled component holds.
      enableMany(storage, newcomers, { ManyWard: true });
      expect(newcomers.map((id) => get(storage, id, Ward.effect))).toStrictEqual([
        undefined,
        undefined,
      ]);
      expect(newcomers.map((id) => get(storage, id, Ward.hp))).toStrictEqual([50, 50]);
    },
  );

  it.each([
    { change: "spawns an entity", victimIndex: undefined },
    { change: "replaces the entity being written", victimIndex: 0 },
    { change: "replaces an entity not yet written", victimIndex: 1 },
  ])("all-rows form skips the newcomer when a read $change", ({ victimIndex }) => {
    const storage = createWardStorage();
    const ids = spawnMany(storage, 3);
    const victim = victimIndex === undefined ? undefined : ids[victimIndex];
    wardedIds(storage);
    const spawned: EntityId[] = [];
    const values = wardValuesRunning(1, () => {
      if (victim !== undefined) despawn(storage, victim);
      spawned.push(spawn(storage));
    });

    enableMany(storage, { ManyWard: values });

    const [newcomer] = spawned;
    assert(newcomer != null);

    expect(has(storage, newcomer, Ward)).toBe(false);
    expect(wardedIds(storage)).not.toContain(newcomer);
    // Enabling without values shows what the disabled component holds.
    enable(storage, newcomer, Ward);
    expect(get(storage, newcomer, Ward.effect)).toBeUndefined();
    expect(get(storage, newcomer, Ward.hp)).toBe(50);
  });

  it("all-rows form reaches every row when a read enables all rows of a larger storage", () => {
    const storage = createWardStorage();
    const larger = createWardStorage();
    const ids = spawnMany(storage, 3);
    spawnMany(larger, 8);
    const values = wardValuesRunning(1, () => {
      enableMany(larger, { ManyWard: { hp: 20 } });
    });

    enableMany(storage, { ManyWard: values });

    expect(ids.map((id) => get(storage, id, Ward.hp))).toStrictEqual([75, 75, 75]);
    expect(wardedIds(storage)).toStrictEqual(new Set(ids));
  });
});

describe("enableMany without ids", () => {
  it("keeps a component enabled when it is enabled again", () => {
    const { storage } = createStorage();
    const id = spawn(storage, { ManyShield: true });

    enableMany(storage, { ManyShield: true });

    expect(has(storage, id, Shield)).toBe(true);
  });

  it("enables component on ALL entities in archetype", () => {
    const { storage } = createStorage();
    const ids = spawnMany(storage, 3);

    enableMany(storage, { ManyStunned: true });

    for (const id of ids) {
      expect(has(storage, id, Stunned)).toBe(true);
    }
  });
});

describe("disableMany", () => {
  it.each<{ form: string; act: (storage: ManyStorage, id: EntityId) => void }>([
    {
      form: "with ids",
      act: (storage, id) => {
        disableMany(storage, [id], [Stunned]);
      },
    },
    {
      form: "without ids",
      act: (storage) => {
        disableMany(storage, [Stunned]);
      },
    },
  ])("leaves unlisted components as they were $form", ({ act }) => {
    const { storage } = createStorage();
    const id = spawn(storage, { ManyStunned: true, ManyOnFire: true });

    act(storage, id);

    expect(has(storage, id, Stunned)).toBe(false);
    expect(has(storage, id, OnFire)).toBe(true);
    expect(has(storage, id, Shield)).toBe(false);
  });
});

describe("disableMany with ids", () => {
  it("disables optional tag on listed entities, leaves unlisted unchanged", () => {
    const { storage } = createStorage();
    const idA = spawn(storage);
    const idB = spawn(storage);
    const idC = spawn(storage);
    enableMany(storage, { ManyStunned: true });

    disableMany(storage, [idA, idB], [Stunned]);

    expect(has(storage, idA, Stunned)).toBe(false);
    expect(has(storage, idB, Stunned)).toBe(false);
    expect(has(storage, idC, Stunned)).toBe(true);
  });

  it("disables multiple components in one call", () => {
    const { storage } = createStorage();
    const id = spawn(storage);
    enableMany(storage, [id], { ManyStunned: true, ManyOnFire: true });

    disableMany(storage, [id], [Stunned, OnFire]);

    expect(has(storage, id, Stunned)).toBe(false);
    expect(has(storage, id, OnFire)).toBe(false);
  });

  it("leaves a component that was never enabled disabled", () => {
    const { storage } = createStorage();
    const id = spawn(storage);

    disableMany(storage, [id], [Stunned]);

    expect(has(storage, id, Stunned)).toBe(false);
  });

  it("errors on a stale entity ID with zero rows changed #checked", () => {
    const { storage } = createStorage();
    const idA = spawn(storage);
    const idB = spawn(storage);
    enableMany(storage, { ManyStunned: true });
    despawn(storage, idB);

    expect(() => {
      disableMany(storage, [idA, idB], [Stunned]);
    }).toThrow(ERROR_STALE_ENTITY_ID);
    expect(has(storage, idA, Stunned)).toBe(true);
  });

  it("errors on a non-optional component in the comps array with zero rows changed", () => {
    const { storage } = createStorage();
    const id = spawn(storage);
    enableMany(storage, [id], { ManyStunned: true });

    expect(() => {
      // @ts-expect-error Position is required, not optional — runtime validates too
      disableMany(storage, [id], [Stunned, Position]);
    }).toThrow("ManyPosition");
    expect(has(storage, id, Stunned)).toBe(true);
  });

  it("errors on an empty comps array", () => {
    const { storage } = createStorage();
    const id = spawn(storage);

    expect(() => {
      // @ts-expect-error the empty tuple is rejected at the type level too
      disableMany(storage, [id], []);
    }).toThrow(ERROR_DISABLE_MANY_EMPTY);
  });
});

describe("disableMany without ids", () => {
  it("leaves a component that was never enabled disabled", () => {
    const { storage } = createStorage();
    const id = spawn(storage);

    disableMany(storage, [Stunned]);

    expect(has(storage, id, Stunned)).toBe(false);
  });

  it("disables component on ALL entities in archetype", () => {
    const { storage } = createStorage();
    const ids = spawnMany(storage, 3);
    enableMany(storage, { ManyStunned: true });

    disableMany(storage, [Stunned]);

    for (const id of ids) {
      expect(has(storage, id, Stunned)).toBe(false);
    }
  });
});

describe("batch matched sync (apply-mask-many parity)", () => {
  it("enableMany to a satisfying state matches every entity", () => {
    const { storage, matchedIds } = createParityStorage();
    const id1 = spawn(storage);
    const id2 = spawn(storage);

    matchedIds();

    enableMany(storage, { ParityAlpha: true, ParityBeta: true });

    expect(matchedIds()).toStrictEqual([id2, id1]);
  });

  it("disableMany clearing the any-clause drops entities from the set", () => {
    const { storage, matchedIds } = createParityStorage();
    const id1 = spawn(storage);
    const id2 = spawn(storage);

    matchedIds();

    enableMany(storage, { ParityAlpha: true, ParityBeta: true });

    expect(matchedIds()).toStrictEqual([id2, id1]);

    disableMany(storage, [Beta]);

    expect(matchedIds()).toStrictEqual([]);
  });

  it("ids-form enableMany adds exactly the listed rows to the visit set", () => {
    const { storage, matchedIds } = createParityStorage();
    const idA = spawn(storage);
    const idB = spawn(storage);
    spawn(storage);

    matchedIds();

    enableMany(storage, [idA, idB], { ParityAlpha: true, ParityGamma: true });

    expect(matchedIds()).toStrictEqual([idB, idA]);
  });

  it("ids-form disableMany removes exactly the listed rows from the visit set", () => {
    const { storage, matchedIds } = createParityStorage();
    const idA = spawn(storage);
    const idB = spawn(storage);

    matchedIds();

    enableMany(storage, { ParityAlpha: true, ParityBeta: true });

    disableMany(storage, [idA], [Alpha]);

    expect(matchedIds()).toStrictEqual([idB]);
  });

  it("batch refresh skips matchers whose filter mask doesn't overlap the changed bits", () => {
    const { storage, matchedIds } = createParityStorage();
    const idMatch = spawn(storage, { ParityAlpha: true, ParityBeta: true });
    spawn(storage, { ParityAlpha: true });

    matchedIds();

    // Extra is outside the parity filter's mask: batch-enabling it must not
    // recompute (or disturb) the parity matcher's visit set.
    enableMany(storage, { ParityExtra: true });

    expect(matchedIds()).toStrictEqual([idMatch]);
  });
});
