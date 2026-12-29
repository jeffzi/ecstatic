import { describe, expect, it } from "vitest";

import {
  archetype,
  components,
  createWorld,
  despawn,
  each,
  enable,
  get,
  query,
  querySources,
  ref,
  register,
  relation,
  set,
  spawn,
} from "../../../src/ecstatic/index.js";

const { ViewTestPosition: Position } = components({
  ViewTestPosition: { x: 0, y: 0 },
});
const { ViewTestVelocity: Velocity } = components({
  ViewTestVelocity: { vx: 0, vy: 0 },
});
const { ViewTestHealth: Health } = components({
  ViewTestHealth: { hp: 100, maxHp: 100 },
});
const { ViewTestRefComp: RefComp } = components({
  ViewTestRefComp: { data: ref<number[]>() },
});

describe("view — field access", () => {
  it("reads and writes fields via view", () => {
    const world = createWorld();
    const Arch = archetype([Position, Velocity]);
    const storage = register(world, Arch);

    const id = spawn(storage, {
      ViewTestPosition: { x: 10, y: 20 },
      ViewTestVelocity: { vx: 1, vy: 2 },
    });

    each(storage, (e) => {
      expect(e.ViewTestPosition.x).toBe(10);
      expect(e.ViewTestPosition.y).toBe(20);
      e.ViewTestPosition.x = 99;
      e.ViewTestPosition.y = 88;
    });

    expect(get(storage, id, Position.x)).toBe(99);
    expect(get(storage, id, Position.y)).toBe(88);
  });

  it("ref field readable and writable", () => {
    const world = createWorld();
    const Arch = archetype([Position, RefComp]);
    const storage = register(world, Arch);

    const arr = [1, 2, 3];
    const id = spawn(storage, {
      ViewTestPosition: { x: 0, y: 0 },
      ViewTestRefComp: { data: arr },
    });

    let readData: number[] | undefined;
    each(storage, (e) => {
      readData = e.ViewTestRefComp.data;
      e.ViewTestRefComp.data = [4, 5];
    });

    expect(readData).toBe(arr);
    const after = get(storage, id, RefComp.data);
    expect(after).toBeDefined();
    expect(after?.[0]).toBe(4);
    expect(after?.[1]).toBe(5);
  });
});

describe("view — nested each", () => {
  it("writes the outer view's fields while an inner pass walks the same storage", () => {
    const world = createWorld();
    const Arch = archetype([Position]);
    const storage = register(world, Arch);

    spawn(storage, { ViewTestPosition: { x: 1, y: 0 } });
    spawn(storage, { ViewTestPosition: { x: 2, y: 0 } });

    each(storage, (outer) => {
      each(storage, (inner) => {
        if (outer.id !== inner.id) {
          outer.ViewTestPosition.y += inner.ViewTestPosition.x;
        }
      });
    });

    // Backward iteration: entity 2 (x=2) accumulates y from entity 1,
    // entity 1 (x=1) accumulates y from entity 2.
    const ys: number[] = [];
    each(storage, (e) => {
      ys.push(e.ViewTestPosition.y);
    });

    expect(ys[0]).toBe(1);
    expect(ys[1]).toBe(2);
  });

  it("inner loop despawns its own current entity without affecting outer iteration", () => {
    const world = createWorld();
    const OuterArch = archetype([Position, Velocity]);
    const InnerArch = archetype([Health]);
    const outer = register(world, OuterArch);
    const inner = register(world, InnerArch);

    spawn(outer);
    spawn(outer);
    spawn(inner, { ViewTestHealth: { hp: 10, maxHp: 100 } });
    spawn(inner, { ViewTestHealth: { hp: 20, maxHp: 100 } });
    spawn(inner, { ViewTestHealth: { hp: 30, maxHp: 100 } });

    let outerVisits = 0;
    each(outer, () => {
      outerVisits++;
      each(inner, (e) => {
        despawn(inner, e.id);
      });
    });

    expect(outerVisits).toBe(2);
    // Inner storage fully drained (first outer pass despawns all 3)
    expect(inner.n).toBe(0);
  });
});

describe("view — optional accessors", () => {
  const { ViewOptPos: OptPos } = components({ ViewOptPos: { x: 0, y: 0 } });
  const { ViewOptShield: OptShield } = components({ ViewOptShield: { hp: 50, defense: 10 } });
  const { ViewOptStunned: OptStunned } = components({ ViewOptStunned: {} });
  const { ViewOptOnFire: OptOnFire } = components({ ViewOptOnFire: {} });

  /** A world and its storage with a required tag, an optional data component and an optional tag. */
  function createOptStorage() {
    const world = createWorld();
    const storage = register(world, archetype([OptPos, OptOnFire], [OptShield, OptStunned]));
    return { world, storage };
  }

  it("reads an enabled data optional as its mutable fields record", () => {
    const { storage } = createOptStorage();
    const id = spawn(storage, { ViewOptShield: { hp: 75 } });

    const hpSeen: (number | undefined)[] = [];
    each(storage, (e) => {
      hpSeen.push(e.ViewOptShield?.hp);
      if (e.ViewOptShield != null) e.ViewOptShield.hp = 33;
    });

    expect(hpSeen).toStrictEqual([75]);
    expect(get(storage, id, OptShield.hp)).toBe(33);
  });

  it("enable/disable inside the loop changes what later-bound rows read in the same pass", () => {
    const { storage } = createOptStorage();
    // Iteration is reverse (last row first): enabling the tag on the
    // first-spawned entity from the last-spawned entity's callback must make
    // the later-bound row read it in the same pass.
    const idFirst = spawn(storage);
    const idLast = spawn(storage);

    const seen: (true | undefined)[] = [];
    each(storage, (e) => {
      if (e.id === idLast) {
        enable(storage, idFirst, OptStunned);
      }
      seen.push(e.ViewOptStunned);
    });

    expect(seen).toStrictEqual([undefined, true]);
  });

  it("reads through column growth (accessors stay live after the arrays are replaced)", () => {
    const { storage } = createOptStorage();
    const first = spawn(storage, { ViewOptShield: { hp: 1 } });

    each(storage, (e) => {
      // Bind once so the view exists, then grow the storage past its initial
      // capacity — the same accessor objects must read the replaced columns.
      expect(e.ViewOptShield?.hp).toBe(1);
    });
    for (let i = 0; i < 20; i++) {
      spawn(storage);
    }
    set(storage, first, OptShield.hp, 7);

    let hpOfFirst: number | undefined;
    each(storage, (e) => {
      if (e.id === first) {
        hpOfFirst = e.ViewOptShield?.hp;
      }
    });
    expect(hpOfFirst).toBe(7);
  });
});

describe("view — read-only slots", () => {
  const { ViewSlotPlace: Place } = components({ ViewSlotPlace: { x: 0, y: 0 } });
  const { ViewSlotShield: Shield } = components({ ViewSlotShield: { hp: 50 } });
  const { ViewSlotBurning: Burning } = components({ ViewSlotBurning: {} });
  const Bond = relation("ViewSlotBond");

  /** Assigns `value` to the view's slot `name`, past the read-only type. */
  function assignSlot(view: object, name: string, value: unknown): void {
    (view as Record<string, unknown>)[name] = value;
  }

  it.each([
    { kind: "a required data slot", name: "ViewSlotPlace", value: { x: 7, y: 7 } },
    { kind: "a required tag slot", name: "ViewSlotBurning", value: false },
    { kind: "an optional slot", name: "ViewSlotShield", value: { hp: 7 } },
  ])("rejects an assignment to $kind", ({ name, value }) => {
    const storage = register(createWorld(), archetype([Place, Burning], [Shield]));
    spawn(storage, { ViewSlotShield: {} });

    expect(() => {
      each(storage, (e) => {
        assignSlot(e, name, value);
      });
    }).toThrow(TypeError);
  });

  it("rejects an assignment to a slot of a query view", () => {
    const world = createWorld();
    spawn(register(world, archetype([Place])));

    expect(() => {
      query(world, [Place], (e) => {
        assignSlot(e, "ViewSlotPlace", { x: 7, y: 7 });
      });
    }).toThrow(TypeError);
  });

  it("rejects an assignment to a slot of a querySources view", () => {
    const world = createWorld();
    const target = spawn(register(world, archetype([Place])));
    spawn(register(world, archetype([Place, Bond])), { ViewSlotBond: { target } });

    expect(() => {
      querySources(world, Bond, target, [Place], (e) => {
        assignSlot(e, "ViewSlotPlace", { x: 7, y: 7 });
      });
    }).toThrow(TypeError);
  });
});

describe("view — enumerable accessors", () => {
  const { ViewEnumPlace: Place } = components({ ViewEnumPlace: { x: 0, y: 0 } });
  const { ViewEnumFlag: Flag } = components({ ViewEnumFlag: { active: false, count: 0 } });
  const { ViewEnumShield: Shield } = components({ ViewEnumShield: { hp: 50, defense: 10 } });
  const { ViewEnumBurning: Burning } = components({ ViewEnumBurning: {} });
  const { ViewEnumStunned: Stunned } = components({ ViewEnumStunned: {} });

  /** Serializes a view to JSON and parses it back, as a consumer of the JSON would see it. */
  function roundTrip(view: object): unknown {
    return JSON.parse(JSON.stringify(view));
  }

  it.each([{ active: true }, { active: false }])(
    "spreads and serializes boolean field $active as a boolean",
    ({ active }) => {
      const storage = register(createWorld(), archetype([Flag]));
      spawn(storage, { ViewEnumFlag: { active } });

      const seen: unknown[] = [];
      each(storage, (e) => {
        seen.push([{ ...e.ViewEnumFlag }, JSON.stringify(e.ViewEnumFlag)]);
      });

      expect(seen).toStrictEqual([
        [{ active, count: 0 }, `{"active":${String(active)},"count":0}`],
      ]);
    },
  );

  it("serializes id, data fields, and enabled tags, omitting disabled optionals", () => {
    const storage = register(createWorld(), archetype([Place, Burning], [Shield, Stunned]));
    const shielded = spawn(storage, { ViewEnumPlace: { x: 1, y: 2 }, ViewEnumShield: { hp: 75 } });
    const stunned = spawn(storage, { ViewEnumStunned: true });

    const serialized = new Map<number, unknown>();
    each(storage, (e) => {
      serialized.set(e.id, roundTrip(e));
    });

    expect(serialized).toStrictEqual(
      new Map<number, unknown>([
        [
          stunned,
          {
            id: stunned,
            ViewEnumPlace: { x: 0, y: 0 },
            ViewEnumBurning: true,
            ViewEnumStunned: true,
          },
        ],
        [
          shielded,
          {
            id: shielded,
            ViewEnumPlace: { x: 1, y: 2 },
            ViewEnumBurning: true,
            ViewEnumShield: { hp: 75, defense: 10 },
          },
        ],
      ]),
    );
  });
});
