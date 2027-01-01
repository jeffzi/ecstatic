import { assert, describe, expect, it } from "vitest";

import { ERROR_DISABLE_MANY_EMPTY } from "../../../src/ecstatic/entity/optional.js";
import { ERROR_STALE_ENTITY_ID } from "../../../src/ecstatic/entity/resolve.js";
import {
  type EntityId,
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
const { ManyWard: Ward } = components({
  ManyWard: { hp: 50, effect: ref<{ charges: number }>() },
});

const EFFECT = { charges: 1 };
const WRITTEN_WARD = { effect: EFFECT, hp: 75 };
const DEFAULT_WARD = { effect: undefined, hp: 50 };

/** A storage of positions with an optional shield, ward and two optional tags. */
function createStorage() {
  const storage = register(createWorld(), archetype([Position], [Shield, Stunned, OnFire, Ward]));
  return { storage };
}

type ManyStorage = ReturnType<typeof createStorage>["storage"];

/** Shield and ward values `enableMany` writes in the tests that run both forms or a getter. */
interface ManyValues {
  readonly ManyShield?: { readonly hp?: number; readonly defense?: number };
  readonly ManyWard?: { readonly hp?: number; readonly effect?: { charges: number } };
}

/** Both forms of `enableMany`, for calls whose ID list names every entity of the storage. */
const forms = [
  {
    form: "ids form",
    apply: (storage: ManyStorage, ids: readonly EntityId[], values: ManyValues) => {
      enableMany(storage, ids, values);
    },
  },
  {
    form: "all-rows form",
    apply: (storage: ManyStorage, _ids: readonly EntityId[], values: ManyValues) => {
      enableMany(storage, values);
    },
  },
];

/** Ids of every entity in `storage`. */
function allIds(storage: ManyStorage): EntityId[] {
  const ids: EntityId[] = [];
  each(storage, (e) => {
    ids.push(e.id);
  });
  return ids;
}

/** Ids a filtered `each()` visits. An early call caches matches the next write must refresh. */
function wardedIds(storage: ManyStorage): Set<EntityId> {
  const visited = new Set<EntityId>();
  each(storage, { all: [Ward] }, (e) => {
    visited.add(e.id);
  });
  return visited;
}

/** Ward values of each entity in `ids`. */
function wardsOf(storage: ManyStorage, ids: readonly EntityId[]) {
  return ids.map((id) => ({
    effect: get(storage, id, Ward.effect),
    hp: get(storage, id, Ward.hp),
  }));
}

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

describe("enableMany values", () => {
  it("keeps a component enabled when values are written to it again", () => {
    const { storage } = createStorage();
    const id = spawn(storage, { ManyShield: true });

    enableMany(storage, [id], { ManyShield: { hp: 75 } });

    expect(has(storage, id, Shield)).toBe(true);
  });

  it.each(forms)("$form keeps the current value of an absent or undefined field", ({ apply }) => {
    const { storage } = createStorage();
    const id = spawn(storage);
    enable(storage, id, Shield, { hp: 75, defense: 5 });
    disableMany(storage, [id], [Shield]);

    // @ts-expect-error the types reject an explicit undefined; JavaScript callers can still pass one
    apply(storage, [id], { ManyShield: { hp: undefined } });

    expect(get(storage, id, Shield.hp)).toBe(75);
    expect(get(storage, id, Shield.defense)).toBe(5);
  });

  it.each(forms)("$form reads each field once and gives every entity that value", ({ apply }) => {
    const { storage } = createStorage();
    const ids = spawnMany(storage, 3);
    const reads = { shieldHp: 0, defense: 0, wardHp: 0 };

    apply(storage, ids, {
      ManyShield: {
        get hp(): number {
          reads.shieldHp += 1;
          return 70 + reads.shieldHp;
        },
        get defense(): number {
          reads.defense += 1;
          return 20 + reads.defense;
        },
      },
      ManyWard: {
        effect: EFFECT,
        get hp(): number {
          reads.wardHp += 1;
          return 30 + reads.wardHp;
        },
      },
    });

    expect(reads).toStrictEqual({ shieldHp: 1, defense: 1, wardHp: 1 });
    expect(ids.map((id) => get(storage, id, Shield.hp))).toStrictEqual([71, 71, 71]);
    expect(ids.map((id) => get(storage, id, Shield.defense))).toStrictEqual([21, 21, 21]);
    expect(wardsOf(storage, ids)).toStrictEqual(ids.map(() => ({ effect: EFFECT, hp: 31 })));
  });

  it.each([
    {
      call: "an empty ID list",
      act: (values: ManyValues) => {
        const { storage } = createStorage();
        spawn(storage);
        enableMany(storage, [], values);
      },
    },
    {
      call: "a storage with no entities",
      act: (values: ManyValues) => {
        const { storage } = createStorage();
        enableMany(storage, values);
      },
    },
  ])("reads no field for $call", ({ act }) => {
    let reads = 0;

    act({
      ManyShield: {
        get hp(): number {
          reads += 1;
          return 75;
        },
      },
    });

    expect(reads).toBe(0);
  });
});

describe("enableMany when reading a value changes the storage", () => {
  /** Ward values whose `effect` getter calls `run`. */
  function wardValuesRunning(run: () => void) {
    return {
      get effect(): typeof EFFECT {
        run();
        return EFFECT;
      },
      hp: 75,
    };
  }

  it.each([
    {
      change: "grows the storage",
      act: (storage: ManyStorage) => {
        spawnMany(storage, 16);
      },
    },
    {
      change: "despawns an unlisted entity",
      act: (storage: ManyStorage, unlisted: EntityId) => {
        despawn(storage, unlisted);
      },
    },
  ])("ids form writes exactly the listed entities when a read $change", ({ act }) => {
    const { storage } = createStorage();
    const [first, listedA, second, listedB] = spawnMany(storage, 4);
    assert(first != null && listedA != null && second != null && listedB != null);
    const listed: EntityId[] = [listedA, listedB];
    wardedIds(storage);
    const values = wardValuesRunning(() => {
      act(storage, first);
    });

    enableMany(storage, listed, { ManyWard: values });

    const unlisted = allIds(storage).filter((id) => !listed.includes(id));
    expect(unlisted).toContain(second);
    expect(wardsOf(storage, listed)).toStrictEqual([WRITTEN_WARD, WRITTEN_WARD]);
    expect(listed.map((id) => has(storage, id, Ward))).toStrictEqual([true, true]);
    expect(unlisted.filter((id) => has(storage, id, Ward))).toStrictEqual([]);
    expect(wardedIds(storage)).toStrictEqual(new Set(listed));
    // Enabling without values shows what the disabled component holds.
    enableMany(storage, unlisted, { ManyWard: true });
    expect(wardsOf(storage, unlisted)).toStrictEqual(unlisted.map(() => DEFAULT_WARD));
  });

  it("ids form errors with no entity changed when a read despawns a listed one #checked", () => {
    const { storage } = createStorage();
    const ids = spawnMany(storage, 4);
    const victim = ids[2];
    assert(victim != null);
    wardedIds(storage);
    const values = wardValuesRunning(() => {
      despawn(storage, victim);
    });

    expect(() => {
      enableMany(storage, ids, { ManyWard: values });
    }).toThrow(ERROR_STALE_ENTITY_ID);

    const survivors = ids.filter((id) => id !== victim);
    expect(survivors.map((id) => has(storage, id, Ward))).toStrictEqual([false, false, false]);
    expect(wardedIds(storage)).toStrictEqual(new Set());
    // Enabling without values shows what the disabled component holds.
    enableMany(storage, survivors, { ManyWard: true });
    expect(wardsOf(storage, survivors)).toStrictEqual(survivors.map(() => DEFAULT_WARD));
  });

  it.each([
    {
      change: "grows the storage",
      act: (storage: ManyStorage) => {
        spawnMany(storage, 16);
      },
      count: 19,
    },
    {
      change: "replaces an entity",
      act: (storage: ManyStorage, victim: EntityId) => {
        despawn(storage, victim);
        spawn(storage);
      },
      count: 3,
    },
    {
      change: "despawns an entity whose row the last one takes",
      act: (storage: ManyStorage, victim: EntityId) => {
        despawn(storage, victim);
      },
      count: 2,
    },
  ])("all-rows form writes every entity left alive when a read $change", ({ act, count }) => {
    const { storage } = createStorage();
    const [victim] = spawnMany(storage, 3);
    assert(victim != null);
    wardedIds(storage);
    const values = wardValuesRunning(() => {
      act(storage, victim);
    });

    enableMany(storage, { ManyWard: values });

    const ids = allIds(storage);
    expect(ids).toHaveLength(count);
    expect(wardsOf(storage, ids)).toStrictEqual(ids.map(() => WRITTEN_WARD));
    expect(ids.filter((id) => !has(storage, id, Ward))).toStrictEqual([]);
    expect(wardedIds(storage)).toStrictEqual(new Set(ids));
  });

  it("all-rows form leaves nothing in the row a read frees", () => {
    const { storage } = createStorage();
    const [victim] = spawnMany(storage, 3);
    assert(victim != null);
    wardedIds(storage);
    const values = wardValuesRunning(() => {
      despawn(storage, victim);
    });

    enableMany(storage, { ManyWard: values });

    const newcomer = spawn(storage);
    expect(has(storage, newcomer, Ward)).toBe(false);
    expect(wardedIds(storage)).not.toContain(newcomer);
    // Enabling without values shows what the disabled component holds.
    enable(storage, newcomer, Ward);
    expect(wardsOf(storage, [newcomer])).toStrictEqual([DEFAULT_WARD]);
  });

  it.each(forms)("$form changes no entity when a read throws", ({ apply }) => {
    const { storage } = createStorage();
    const ids = spawnMany(storage, 2);
    wardedIds(storage);
    const values = {
      effect: EFFECT,
      get hp(): number {
        throw new Error("banana");
      },
    };

    expect(() => {
      apply(storage, ids, { ManyWard: values });
    }).toThrow("banana");

    expect(ids.map((id) => has(storage, id, Ward))).toStrictEqual([false, false]);
    expect(wardedIds(storage)).toStrictEqual(new Set());
    // Enabling without values shows what the disabled component holds.
    enableMany(storage, ids, { ManyWard: true });
    expect(wardsOf(storage, ids)).toStrictEqual([DEFAULT_WARD, DEFAULT_WARD]);
  });

  it.each(forms)("$form keeps its own values when a read enables another storage", ({ apply }) => {
    const { storage } = createStorage();
    const { storage: larger } = createStorage();
    const ids = spawnMany(storage, 3);
    const largerIds = spawnMany(larger, 8);
    const nested = { effect: { charges: 2 }, hp: 20 };
    const values = {
      effect: EFFECT,
      get hp(): number {
        apply(larger, largerIds, { ManyWard: nested });
        return 75;
      },
    };

    apply(storage, ids, { ManyWard: values });

    expect(wardsOf(storage, ids)).toStrictEqual(ids.map(() => WRITTEN_WARD));
    expect(wardsOf(larger, largerIds)).toStrictEqual(largerIds.map(() => nested));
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
