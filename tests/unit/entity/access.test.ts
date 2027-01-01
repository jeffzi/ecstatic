import { describe, expect, it } from "vitest";

import { ERROR_RELATION_TARGET_WRITE } from "../../../src/ecstatic/entity/access.js";
import {
  ERROR_STALE_ENTITY_ID,
  ERROR_WRONG_STORAGE,
} from "../../../src/ecstatic/entity/resolve.js";
import {
  archetype,
  component,
  components,
  createWorld,
  despawn,
  enable,
  get,
  ref,
  register,
  relation,
  set,
  spawn,
  spawnMany,
} from "../../../src/ecstatic/index.js";
import { despawnOnRead, spawnVictim } from "../fixtures.js";

// Use unique prefixes to avoid collisions with other test files
const { AccessPos: Position } = components({
  AccessPos: { x: 0, y: 0 },
});

const { AccessVel: Velocity } = components({
  AccessVel: { vx: 0, vy: 0 },
});

const { AccessHp: Health } = components({
  AccessHp: { hp: 100 },
});

describe("get", () => {
  it("returns the current field value", () => {
    const world = createWorld();
    const Arch = archetype([Position]);
    const storage = register(world, Arch);
    const id = spawn(storage, { [Position.__ecstatic_name]: { x: 7, y: 3 } });

    expect(get(storage, id, Position.x)).toBe(7);
    expect(get(storage, id, Position.y)).toBe(3);
  });

  it("errors on a stale (despawned) entity ID #checked", () => {
    const world = createWorld();
    const Arch = archetype([Health]);
    const storage = register(world, Arch);
    const id = spawn(storage);
    despawn(storage, id);

    expect(() => {
      get(storage, id, Health.hp);
    }).toThrow(ERROR_STALE_ENTITY_ID);
  });

  it("errors if component is not on this archetype", () => {
    const world = createWorld();
    const Arch = archetype([Position]);
    const storage = register(world, Arch);
    const id = spawn(storage);

    expect(() => {
      get(storage, id, Velocity.vx);
    }).toThrow("AccessVel");
  });

  it("errors when the ID belongs to a different storage in the same world #checked", () => {
    const world = createWorld();
    const storage1 = register(world, archetype([Position]));
    const storage2 = register(world, archetype([Velocity]));
    const id = spawn(storage1);

    expect(() => {
      get(storage2, id, Velocity.vx);
    }).toThrow(ERROR_WRONG_STORAGE);
  });

  describe("when field descriptor is invalid", () => {
    it("errors when component has no data fields (enabled optional tag)", () => {
      const AccessTag = component("AccessTag");
      const world = createWorld();
      const Arch = archetype([Position], [AccessTag]);
      const storage = register(world, Arch);
      const id = spawn(storage);
      // Enabled so the access clears the disabled-optional guard and reaches
      // the no-data-fields check.
      enable(storage, id, AccessTag);

      expect(() => {
        get(storage, id, { __ecstatic_component: AccessTag, __ecstatic_field: "x" });
      }).toThrow("AccessTag");
    });

    it("errors on unknown field name", () => {
      const world = createWorld();
      const Arch = archetype([Position]);
      const storage = register(world, Arch);
      const id = spawn(storage);

      expect(() => {
        get(storage, id, { __ecstatic_component: Position, __ecstatic_field: "banana" });
      }).toThrow("banana");
    });
  });
});

describe("set", () => {
  it("writes a single field and leaves others unchanged", () => {
    const world = createWorld();
    const Arch = archetype([Position]);
    const storage = register(world, Arch);
    const id = spawn(storage);

    set(storage, id, Position, { x: 42 });

    expect(get(storage, id, Position.x)).toBe(42);
    expect(get(storage, id, Position.y)).toBe(0);
  });

  it("writes a getter value that despawns an earlier sibling to the moved row", () => {
    const world = createWorld();
    const storage = register(world, archetype([Position]));
    const sibling = spawn(storage);
    const id = spawn(storage);
    const values = despawnOnRead(storage, sibling, "x", 42);

    set(storage, id, Position, values);

    expect(get(storage, id, Position.x)).toBe(42);
  });

  it("throws and leaves the other rows alone when a getter despawns the entity #checked", () => {
    const world = createWorld();
    const storage = register(world, archetype([Position]));
    const { bystander, victim } = spawnVictim(world, storage);
    const values = despawnOnRead(storage, victim, "x", 99);

    expect(() => {
      set(storage, victim, Position, values);
    }).toThrow(ERROR_STALE_ENTITY_ID);
    expect(get(storage, bystander, Position.x)).toBe(0);
  });

  it("writes a getter value that grows the storage, reading it once", () => {
    const world = createWorld();
    const storage = register(world, archetype([Position]));
    const id = spawn(storage);
    let reads = 0;
    const values = {
      get x(): number {
        reads += 1;
        spawnMany(storage, 16);
        return 42;
      },
    };

    set(storage, id, Position, values);

    expect(get(storage, id, Position.x)).toBe(42);
    expect(reads).toBe(1);
  });

  it("changes nothing when a getter throws", () => {
    const world = createWorld();
    const storage = register(world, archetype([Position]));
    const id = spawn(storage);
    const values = {
      x: 42,
      get y(): number {
        throw new Error("unreadable");
      },
    };

    expect(() => {
      set(storage, id, Position, values);
    }).toThrow("unreadable");
    expect(get(storage, id, Position.x)).toBe(0);
  });

  it.each([
    {
      inner: "writes another entity",
      innerValues: { x: 1, y: 2 },
      stored: { x: 1, y: 2 },
    },
    {
      inner: "throws",
      innerValues: {
        x: 1,
        get y(): number {
          throw new Error("unreadable");
        },
      },
      stored: { x: 0, y: 0 },
    },
  ])("keeps its own values when a getter calls set and that call $inner", (testCase) => {
    const world = createWorld();
    const storage = register(world, archetype([Position]));
    const other = spawn(storage);
    const id = spawn(storage);
    const values = {
      x: 42,
      get y(): number {
        try {
          set(storage, other, Position, testCase.innerValues);
        } catch {
          // The outer call goes on after the inner one failed.
        }
        return 43;
      },
    };

    set(storage, id, Position, values);

    expect({
      x: get(storage, id, Position.x),
      y: get(storage, id, Position.y),
    }).toStrictEqual({ x: 42, y: 43 });
    expect({
      x: get(storage, other, Position.x),
      y: get(storage, other, Position.y),
    }).toStrictEqual(testCase.stored);
  });

  it("stores the values that a class instance computes in accessors", () => {
    class Midpoint {
      readonly #span: number;

      constructor(span: number) {
        this.#span = span;
      }

      get x(): number {
        return this.#span / 2;
      }

      get y(): number {
        return this.#span / 4;
      }
    }
    const world = createWorld();
    const storage = register(world, archetype([Position]));
    const id = spawn(storage);

    set(storage, id, Position, new Midpoint(8));

    expect(get(storage, id, Position.x)).toBe(4);
    expect(get(storage, id, Position.y)).toBe(2);
  });

  it("ignores a property that names no field and writes the fields beside it", () => {
    const world = createWorld();
    const storage = register(world, archetype([Position]));
    const id = spawn(storage);
    const values = { banana: 7, x: 42 };

    set(storage, id, Position, values);

    expect(get(storage, id, Position.x)).toBe(42);
    expect(get(storage, id, Position.y)).toBe(0);
  });

  it("stores a value other than true as false in a boolean field", () => {
    const Switch = component("AccessSwitch", { on: true });
    const world = createWorld();
    const storage = register(world, archetype([Switch]));
    const id = spawn(storage);
    const values: object = { on: 1 };

    set(storage, id, Switch, values);

    expect(get(storage, id, Switch.on)).toBe(false);
  });

  describe("when the record names no field", () => {
    const Badge = component("AccessBadge");
    const Marker = component("AccessMarker", { size: 1 });
    const values: object = { banana: 7 };

    /** An entity whose marker is disabled. */
    function createMarked() {
      const storage = register(createWorld(), archetype([Position, Badge], [Marker]));
      return { storage, id: spawn(storage, { AccessPos: { x: 3, y: 4 } }) };
    }

    it("writes nothing", () => {
      const { storage, id } = createMarked();

      set(storage, id, Position, values);

      expect(get(storage, id, Position.x)).toBe(3);
      expect(get(storage, id, Position.y)).toBe(4);
    });

    it.each([
      { state: "not on the archetype", target: Velocity },
      { state: "disabled on the entity", target: Marker },
      { state: "a tag", target: Badge },
    ])("accepts a component that is $state", ({ target }) => {
      const { storage, id } = createMarked();

      expect(() => {
        set(storage, id, target, values);
      }).not.toThrow();
    });

    it("errors on a stale entity ID #checked", () => {
      const { storage, id } = createMarked();
      despawn(storage, id);

      expect(() => {
        set(storage, id, Position, values);
      }).toThrow(ERROR_STALE_ENTITY_ID);
    });
  });

  describe("when the record holds undefined for a field", () => {
    const Sheet = component("AccessSheet", {
      count: 0,
      total: 0,
      lit: false,
      text: "",
      held: ref<string>(),
    });
    const Lamp = component("AccessLamp", { watts: 0, on: false });

    /** Names the lamp's `watts` through an inherited accessor that returns `undefined`. */
    class UnsetLamp {
      get watts(): undefined {
        return undefined;
      }
    }

    /** An entity whose sheet holds no default value and whose lamp is disabled. */
    function createSheet() {
      const world = createWorld();
      const storage = register(world, archetype([Sheet], [Lamp]));
      const id = spawn(storage, {
        AccessSheet: { count: 3, total: 4, lit: true, text: "kept", held: "kept" },
      });
      return { world, storage, id };
    }

    it("keeps the current value of that field and writes the others", () => {
      const { storage, id } = createSheet();

      // @ts-expect-error the types reject an explicit undefined; JavaScript callers can still pass one
      set(storage, id, Sheet, {
        count: undefined,
        lit: undefined,
        text: undefined,
        held: undefined,
        total: 9,
      });

      expect({
        count: get(storage, id, Sheet.count),
        lit: get(storage, id, Sheet.lit),
        text: get(storage, id, Sheet.text),
        held: get(storage, id, Sheet.held),
        total: get(storage, id, Sheet.total),
      }).toStrictEqual({ count: 3, lit: true, text: "kept", held: "kept", total: 9 });
    });

    it("errors for a disabled optional component #checked", () => {
      const { storage, id } = createSheet();

      expect(() => {
        // @ts-expect-error the types reject an explicit undefined; JavaScript callers can still pass one
        set(storage, id, Lamp, { watts: undefined, on: undefined });
      }).toThrow("AccessLamp");
    });

    it("errors for a disabled optional component when the accessor is inherited #checked", () => {
      const { storage, id } = createSheet();
      const values: object = new UnsetLamp();

      expect(() => {
        set(storage, id, Lamp, values);
      }).toThrow("AccessLamp");
    });

    it.each<{ holder: string; values: object }>([
      { holder: "an own property", values: { watts: undefined } },
      { holder: "an inherited accessor", values: new UnsetLamp() },
    ])("errors for a component not on the archetype through $holder", ({ values }) => {
      const storage = register(createWorld(), archetype([Sheet]));
      const id = spawn(storage);

      expect(() => {
        set(storage, id, Lamp, values);
      }).toThrow("AccessLamp not on this archetype");
    });
  });
});

describe("multi-world isolation", () => {
  it("operations resolve IDs against the storage passed to the operation", () => {
    const world1 = createWorld();
    const world2 = createWorld();

    const Arch = archetype([Health]);
    const storage1 = register(world1, Arch);
    const storage2 = register(world2, Arch);

    const id1 = spawn(storage1, { [Health.__ecstatic_name]: { hp: 10 } });
    spawn(storage2, { [Health.__ecstatic_name]: { hp: 20 } });

    set(storage2, id1, Health, { hp: 50 });

    expect(get(storage1, id1, Health.hp)).toBe(10);
    expect(get(storage2, id1, Health.hp)).toBe(50);
  });
});

describe("ref field semantics", () => {
  it("set(storage, id, field, undefined) clears a ref field", () => {
    const { RefClear: RefComp } = components({
      RefClear: { handle: ref() },
    });

    const world = createWorld();
    const Arch = archetype([RefComp]);
    const storage = register(world, Arch);
    const id = spawn(storage, {
      [RefComp.__ecstatic_name]: { handle: { x: 1 } },
    });

    set(storage, id, RefComp.handle, undefined);

    expect(get(storage, id, RefComp.handle)).toBeUndefined();
  });
});

describe("get/set world form", () => {
  it("set(world, id, field, value) writes field value for entity in any archetype", () => {
    const world = createWorld();
    const storage = register(world, archetype([Position]));
    const id = spawn(storage);

    set(world, id, Position.x, 99);

    expect(get(world, id, Position.x)).toBe(99);
  });

  it("get errors on a stale entity ID #checked", () => {
    const world = createWorld();
    const storage = register(world, archetype([Health]));
    const id = spawn(storage);
    despawn(storage, id);

    expect(() => {
      get(world, id, Health.hp);
    }).toThrow(ERROR_STALE_ENTITY_ID);
  });
});

describe("get/set on a disabled optional component", () => {
  // The disabled-optional guard is DEBUG-gated: under NDEBUG the access
  // reads/writes the pre-populated slot silently instead of throwing.
  const { AccessShield: Shield } = components({
    AccessShield: { hp: 50, defense: 10 },
  });

  /** A world and its storage of positions with an optional shield. */
  function createShieldStorage() {
    const world = createWorld();
    const storage = register(world, archetype([Position], [Shield]));
    return { world, storage };
  }

  it("get errors for a disabled optional component #checked", () => {
    const { storage } = createShieldStorage();
    const id = spawn(storage);

    expect(() => {
      get(storage, id, Shield.hp);
    }).toThrow("AccessShield");
  });

  it("set on an enabled optional component writes the field", () => {
    const { storage } = createShieldStorage();
    const id = spawn(storage);
    enable(storage, id, Shield);

    set(storage, id, Shield.hp, 42);

    expect(get(storage, id, Shield.hp)).toBe(42);
  });
});

describe("set relation target field guard", () => {
  const AccessSimple = component("AccessGuardSimple", { v: 0 });

  it("rejects target on the single-field form", () => {
    const SetGuardField = relation("SetGuardField");
    const world = createWorld();
    const simpleStorage = register(world, archetype([AccessSimple]));
    const storage = register(world, archetype([AccessSimple, SetGuardField]));
    const targetId = spawn(simpleStorage);
    const entityId = spawn(storage, { SetGuardField: { target: targetId } });

    expect(() => {
      // @ts-expect-error cannot write relation target field — use link() instead
      set(storage, entityId, SetGuardField.target, targetId);
    }).toThrow(ERROR_RELATION_TARGET_WRITE);
  });

  it("rejects target on the component-record form", () => {
    const SetGuardRecord = relation("SetGuardRecord");
    const world = createWorld();
    const simpleStorage = register(world, archetype([AccessSimple]));
    const storage = register(world, archetype([AccessSimple, SetGuardRecord]));
    const targetId = spawn(simpleStorage);
    const entityId = spawn(storage, { SetGuardRecord: { target: targetId } });

    expect(() => {
      // @ts-expect-error cannot write relation target field — use link() instead
      set(storage, entityId, SetGuardRecord, { target: targetId });
    }).toThrow(ERROR_RELATION_TARGET_WRITE);
  });

  it("rejects an undefined target on the component-record form", () => {
    const SetGuardUndefined = relation("SetGuardUndefined");
    const world = createWorld();
    const targetId = spawn(register(world, archetype([AccessSimple])));
    const storage = register(world, archetype([AccessSimple, SetGuardUndefined]));
    const entityId = spawn(storage, { SetGuardUndefined: { target: targetId } });

    expect(() => {
      // @ts-expect-error cannot write relation target field — use link() instead
      set(storage, entityId, SetGuardUndefined, { target: undefined });
    }).toThrow(ERROR_RELATION_TARGET_WRITE);
  });

  it("allows non-target fields on a data-carrying relation", () => {
    const SetDataRel = relation("SetDataRel", { weight: 0 });
    const world = createWorld();
    const simpleStorage = register(world, archetype([AccessSimple]));
    const storage = register(world, archetype([AccessSimple, SetDataRel]));
    const targetId = spawn(simpleStorage);
    const entityId = spawn(storage, { SetDataRel: { target: targetId, weight: 5 } });

    set(storage, entityId, SetDataRel.weight, 10);

    expect(get(storage, entityId, SetDataRel.weight)).toBe(10);
  });
});
