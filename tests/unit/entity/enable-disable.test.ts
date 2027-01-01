import { enableOne } from "ecstatic/internal";
import { describe, expect, it } from "vitest";

import { ERROR_DISABLE_EMPTY } from "../../../src/ecstatic/entity/optional.js";
import { ERROR_STALE_ENTITY_ID } from "../../../src/ecstatic/entity/resolve.js";
import {
  type EntityId,
  archetype,
  components,
  createWorld,
  despawn,
  disable,
  disableMany,
  each,
  enable,
  enableMany,
  get,
  has,
  hasAny,
  ref,
  register,
  relation,
  spawn,
  spawnMany,
} from "../../../src/ecstatic/index.js";
import { despawnOnRead, rowOf, spawnVictim } from "../fixtures.js";

const { EnDisPosition: Position } = components({
  EnDisPosition: { x: 0, y: 0 },
});
const { EnDisShield: Shield } = components({
  EnDisShield: { hp: 50, defense: 10 },
});
const { EnDisStunned: Stunned } = components({ EnDisStunned: {} });
const { EnDisOnFire: OnFire } = components({ EnDisOnFire: {} });

/** A world and its storage of positions with one optional tag. */
function createStunnedStorage() {
  const world = createWorld();
  const storage = register(world, archetype([Position], [Stunned]));
  return { world, storage };
}

/** A world and its storage of positions with an optional shield. */
function createShieldStorage() {
  const world = createWorld();
  const storage = register(world, archetype([Position], [Shield]));
  return { world, storage };
}

/** A world and its storage of positions with two optional tags. */
function createStunnedOnFireStorage() {
  const world = createWorld();
  const storage = register(world, archetype([Position], [Stunned, OnFire]));
  return { world, storage };
}

describe("enable", () => {
  it("enables a component without fields", () => {
    const { storage } = createStunnedStorage();
    const id = spawn(storage);

    enable(storage, id, Stunned);

    expect(has(storage, id, Stunned)).toBe(true);
  });

  it("accepts record-form input for a component named __ecstatic_default_values", () => {
    const { __ecstatic_default_values: DefaultValues } = components({
      __ecstatic_default_values: { hp: 50, defense: 10 },
    });
    const world = createWorld();
    const storage = register(world, archetype([Position], [DefaultValues]));
    const id = spawn(storage);

    enable(storage, id, { __ecstatic_default_values: { hp: 75 } });

    expect(has(storage, id, DefaultValues)).toBe(true);
    expect(get(storage, id, DefaultValues.hp)).toBe(75);
  });

  it("stores ref-field override values by reference (no clone)", () => {
    const { EnDisAura: Aura } = components({
      EnDisAura: { effect: ref<{ charges: number }>() },
    });
    const world = createWorld();
    const storage = register(world, archetype([Position], [Aura]));
    const id = spawn(storage);
    const obj = { charges: 1 };

    enable(storage, id, Aura, { effect: obj });

    expect(get(storage, id, Aura.effect)).toBe(obj);
  });

  it("is idempotent", () => {
    const { storage } = createStunnedStorage();
    const id = spawn(storage);

    enable(storage, id, Stunned);
    enable(storage, id, Stunned);

    expect(has(storage, id, Stunned)).toBe(true);
  });

  it("errors on non-optional component", () => {
    const { storage } = createStunnedStorage();
    const id = spawn(storage);

    expect(() => {
      // @ts-expect-error Position is required, not optional — runtime validates too
      enable(storage, id, Position);
    }).toThrow("EnDisPosition");
  });
});

describe("disable", () => {
  it("disables an enabled component", () => {
    const { storage } = createStunnedStorage();
    const id = spawn(storage);

    enable(storage, id, Stunned);

    disable(storage, id, Stunned);

    expect(has(storage, id, Stunned)).toBe(false);
  });

  it.each([
    {
      form: "enable",
      reenable: (storage: ReturnType<typeof createShieldStorage>["storage"], id: EntityId) => {
        enable(storage, id, Shield);
      },
    },
    {
      form: "internal enableOne",
      reenable: (storage: ReturnType<typeof createShieldStorage>["storage"], id: EntityId) => {
        enableOne(storage, rowOf(storage, id), Shield);
      },
    },
  ])("$form resumes the disabled value on re-enable with no values", ({ reenable }) => {
    const { storage } = createShieldStorage();
    const id = spawn(storage);
    enable(storage, id, Shield, { hp: 75 });
    disable(storage, id, Shield);

    reenable(storage, id);

    expect(has(storage, id, Shield)).toBe(true);
    expect(get(storage, id, Shield.hp)).toBe(75);
    expect(get(storage, id, Shield.defense)).toBe(10);
  });

  it("merges overrides with retained values on re-enable with partial values", () => {
    const { storage } = createShieldStorage();
    const id = spawn(storage);
    enable(storage, id, Shield, { hp: 75, defense: 5 });
    disable(storage, id, Shield);

    enable(storage, id, Shield, { hp: 99 });

    expect(get(storage, id, Shield.hp)).toBe(99);
    expect(get(storage, id, Shield.defense)).toBe(5);
  });

  it("leaves a component that was never enabled disabled", () => {
    const { storage } = createStunnedStorage();
    const id = spawn(storage);

    disable(storage, id, Stunned);

    expect(has(storage, id, Stunned)).toBe(false);
  });

  it("errors on non-optional component", () => {
    const { storage } = createStunnedStorage();
    const id = spawn(storage);

    expect(() => {
      // @ts-expect-error Position is required, not optional — runtime validates too
      disable(storage, id, Position);
    }).toThrow("EnDisPosition");
  });
});

describe("disable array form", () => {
  it("clears every listed component", () => {
    const { storage } = createStunnedOnFireStorage();
    const id = spawn(storage);
    enable(storage, id, Stunned);
    enable(storage, id, OnFire);

    disable(storage, id, [Stunned, OnFire]);

    expect(hasAny(storage, id, [Stunned, OnFire])).toBe(false);
  });

  it("leaves an unlisted component enabled", () => {
    const { storage } = createStunnedOnFireStorage();
    const id = spawn(storage);
    enable(storage, id, Stunned);
    enable(storage, id, OnFire);

    disable(storage, id, [OnFire]);

    expect(has(storage, id, Stunned)).toBe(true);
    expect(has(storage, id, OnFire)).toBe(false);
  });

  it("pre-validates every element before mutating", () => {
    const { storage } = createStunnedOnFireStorage();
    const id = spawn(storage);
    enable(storage, id, Stunned);

    expect(() => {
      // @ts-expect-error Position is required, not optional — runtime validates too
      disable(storage, id, [Stunned, Position]);
    }).toThrow("EnDisPosition");
    expect(has(storage, id, Stunned)).toBe(true);
  });

  it("errors on an empty component array", () => {
    const { storage } = createStunnedStorage();
    const id = spawn(storage);

    expect(() => {
      // @ts-expect-error the empty tuple is rejected at the type level too
      disable(storage, id, []);
    }).toThrow(ERROR_DISABLE_EMPTY);
  });
});

describe("enable record boolean values", () => {
  it("true enables a data component with resume semantics", () => {
    const { storage } = createShieldStorage();
    const id = spawn(storage);
    enable(storage, id, Shield, { hp: 75 });
    disable(storage, id, Shield);

    enable(storage, id, { EnDisShield: true });

    expect(has(storage, id, Shield)).toBe(true);
    expect(get(storage, id, Shield.hp)).toBe(75);
  });

  it("mixed record: true enables, false skips, object patches", () => {
    const world = createWorld();
    const storage = register(world, archetype([Position], [Shield, Stunned, OnFire]));
    const id = spawn(storage);

    enable(storage, id, { EnDisShield: { hp: 75 }, EnDisStunned: true, EnDisOnFire: false });

    expect(has(storage, id, [Shield, Stunned])).toBe(true);
    expect(has(storage, id, OnFire)).toBe(false);
    expect(get(storage, id, Shield.hp)).toBe(75);
  });

  it("shows in a filter that ran before the enable", () => {
    const { storage } = createStunnedStorage();
    const id = spawn(storage);
    const visited: number[] = [];
    const visitStunned = () => {
      each(storage, { all: [Stunned] }, (e) => {
        visited.push(e.id);
      });
    };
    visitStunned();

    enable(storage, id, { EnDisStunned: true });

    visitStunned();

    expect(visited).toStrictEqual([id]);
  });

  it("keeps a component enabled when the record enables it again", () => {
    const { storage } = createStunnedStorage();
    const id = spawn(storage, { EnDisStunned: true });

    enable(storage, id, { EnDisStunned: true });

    expect(has(storage, id, Stunned)).toBe(true);
  });

  it.each([
    { entry: "values", value: { hp: 75 } },
    { entry: "true", value: true },
  ])(
    "errors when reading a record entry of $entry despawns the entity, leaving the others unchanged #checked",
    ({ value }) => {
      const { world, storage } = createShieldStorage();
      const id = spawn(storage);
      const movedIntoFreedRow = spawn(storage);
      const record = {
        get EnDisShield(): { hp: number } | boolean {
          despawn(world, id);
          return value;
        },
      };

      expect(() => {
        enable(storage, id, record);
      }).toThrow(ERROR_STALE_ENTITY_ID);

      expect(has(storage, movedIntoFreedRow, Shield)).toBe(false);
      // Enabling without values shows what the disabled component holds.
      enable(storage, movedIntoFreedRow, Shield);
      expect(get(storage, movedIntoFreedRow, Shield.hp)).toBe(50);
    },
  );

  it("errors on an unknown component name with earlier entries unapplied", () => {
    const { storage } = createShieldStorage();
    const id = spawn(storage);

    expect(() => {
      // @ts-expect-error Nope is not on this archetype — runtime validates too
      enable(storage, id, { EnDisShield: { hp: 75 }, Nope: true });
    }).toThrow("Nope");

    expect(has(storage, id, Shield)).toBe(false);
    // Enabling without values shows what the disabled component holds.
    enable(storage, id, Shield);
    expect(get(storage, id, Shield.hp)).toBe(50);
  });

  it("errors on a non-optional component with earlier entries unapplied", () => {
    const { storage } = createShieldStorage();
    const id = spawn(storage);

    expect(() => {
      // @ts-expect-error EnDisPosition is required, not optional — runtime validates too
      enable(storage, id, { EnDisShield: { hp: 75 }, EnDisPosition: true });
    }).toThrow("EnDisPosition");

    expect(has(storage, id, Shield)).toBe(false);
    // Enabling without values shows what the disabled component holds.
    enable(storage, id, Shield);
    expect(get(storage, id, Shield.hp)).toBe(50);
  });
});

describe("enable values reads", () => {
  type ShieldStorage = ReturnType<typeof createShieldStorage>["storage"];
  type ShieldValues = { hp?: number; defense?: number };

  const forms: {
    form: string;
    apply: (storage: ShieldStorage, id: EntityId, values: ShieldValues) => void;
  }[] = [
    {
      form: "component form",
      apply: (storage, id, values) => {
        enable(storage, id, Shield, values);
      },
    },
    {
      form: "record form",
      apply: (storage, id, values) => {
        enable(storage, id, { EnDisShield: values });
      },
    },
    {
      form: "internal enableOne",
      apply: (storage, id, values) => {
        enableOne(storage, rowOf(storage, id), Shield, values);
      },
    },
  ];

  it("writes a getter value that grows the storage, reading it once", () => {
    const { storage } = createShieldStorage();
    const id = spawn(storage);
    let reads = 0;
    const values = {
      get hp(): number {
        reads += 1;
        spawnMany(storage, 16);
        return 75;
      },
    };

    enable(storage, id, Shield, values);

    expect(get(storage, id, Shield.hp)).toBe(75);
    expect(reads).toBe(1);
  });

  it.each(forms)(
    "$form writes a getter value that despawns an earlier sibling to the moved row",
    ({ apply }) => {
      const { storage } = createShieldStorage();
      const sibling = spawn(storage);
      const id = spawn(storage);
      const values = despawnOnRead(storage, sibling, "hp", 75);

      apply(storage, id, values);

      expect(get(storage, id, Shield.hp)).toBe(75);
      expect(has(storage, id, Shield)).toBe(true);
    },
  );

  it.each([
    {
      form: "component form",
      apply: (storage: ShieldStorage, id: EntityId, values: ShieldValues) => {
        enable(storage, id, Shield, values);
      },
    },
    {
      form: "record form",
      apply: (storage: ShieldStorage, id: EntityId, values: ShieldValues) => {
        enable(storage, id, { EnDisShield: values });
      },
    },
  ])(
    "$form throws and leaves the other rows alone when a getter despawns the entity #checked",
    ({ apply }) => {
      const { world, storage } = createShieldStorage();
      const { bystander, victim } = spawnVictim(world, storage);
      enable(storage, bystander, Shield, { hp: 7 });

      expect(() => {
        apply(storage, victim, despawnOnRead(storage, victim, "hp", 99));
      }).toThrow(ERROR_STALE_ENTITY_ID);
      expect(get(storage, bystander, Shield.hp)).toBe(7);
    },
  );

  it("keeps the current value of an absent or undefined field", () => {
    const { storage } = createShieldStorage();
    const id = spawn(storage);
    enable(storage, id, Shield, { hp: 75, defense: 5 });
    disable(storage, id, Shield);

    // @ts-expect-error the types reject an explicit undefined; JavaScript callers can still pass one
    enable(storage, id, Shield, { hp: undefined });

    expect(get(storage, id, Shield.hp)).toBe(75);
    expect(get(storage, id, Shield.defense)).toBe(5);
  });
});

describe("world forms", () => {
  it("enable dispatches by id to the owning storage", () => {
    const { world, storage } = createShieldStorage();
    const id = spawn(storage);

    enable(world, id, Shield, { hp: 75 });

    expect(has(storage, id, Shield)).toBe(true);
    expect(get(storage, id, Shield.hp)).toBe(75);
  });

  it("disable dispatches by id to the owning storage", () => {
    const { world, storage } = createStunnedStorage();
    const id = spawn(storage);
    enable(storage, id, Stunned);

    disable(world, id, Stunned);

    expect(has(storage, id, Stunned)).toBe(false);
  });
});

describe("enable/disable reject relations (dynamic path)", () => {
  /** A storage with the optional relation `relName`, and one unlinked entity in it. */
  function createGuardContext<N extends string>(relName: N) {
    const Rel = relation(relName);
    const world = createWorld();
    const storage = register(world, archetype([Position], [Rel]));
    const id = spawn(storage);
    return { Rel, storage, id };
  }

  it("enable errors on relation component", () => {
    const { Rel, storage, id } = createGuardContext("EnableRelGuard_Rel");

    expect(() => {
      // @ts-expect-error relations are toggled via link()/unlink()
      enable(storage, id, Rel);
    }).toThrow(/EnableRelGuard_Rel.* link\(\)/);
  });

  it("disable errors on relation component", () => {
    const { Rel, storage, id } = createGuardContext("DisableRelGuard_Rel");

    expect(() => {
      // @ts-expect-error relations are toggled via link()/unlink()
      disable(storage, id, Rel);
    }).toThrow(/DisableRelGuard_Rel.* unlink\(\)/);
  });

  it("enableMany errors on relation component", () => {
    const { storage, id } = createGuardContext("EnableManyRelGuard_Rel");

    expect(() => {
      // @ts-expect-error relations are toggled via link()/unlink()
      enableMany(storage, [id], { EnableManyRelGuard_Rel: {} });
    }).toThrow(/EnableManyRelGuard_Rel.* link\(\)/);
  });

  it("disableMany errors on relation component", () => {
    const { Rel, storage } = createGuardContext("DisableManyRelGuard_Rel");

    expect(() => {
      // @ts-expect-error relations are toggled via link()/unlink()
      disableMany(storage, [Rel]);
    }).toThrow(/DisableManyRelGuard_Rel.* unlink\(\)/);
  });
});
