import { describe, expect, it } from "vitest";

import {
  archetype,
  components,
  createWorld,
  despawn,
  disable,
  each,
  enable,
  f32,
  get,
  i16,
  register,
  relation,
  set,
  spawn,
  spawnMany,
  u8,
} from "../../../src/ecstatic/index.js";

const { EachTestPosition: Position } = components({
  EachTestPosition: { x: 0, y: 0 },
});
const { EachTestVelocity: Velocity } = components({
  EachTestVelocity: { vx: 0, vy: 0 },
});

describe("each — single archetype", () => {
  it("calls callback once per entity with correct args", () => {
    const world = createWorld();
    const Arch = archetype([Position, Velocity]);
    const storage = register(world, Arch);

    const id1 = spawn(storage);
    const id2 = spawn(storage);

    const visitedIds: number[] = [];
    each(storage, (e) => {
      visitedIds.push(e.id);
    });

    // Backward iteration: id2 first (higher index), then id1
    expect(visitedIds).toHaveLength(2);
    expect(visitedIds[0]).toBe(id2);
    expect(visitedIds[1]).toBe(id1);
  });
});

describe("each — edge cases", () => {
  it("reads and writes every field kind through the view after mid-pass growth", () => {
    const { EachTestMixed: Mixed } = components({
      EachTestMixed: { on: false, w: u8(3), s: i16(-2), f: f32(1.5), label: "n" },
    });
    const storage = register(createWorld(), archetype([Mixed]));
    const ids = spawnMany(storage, 8);

    let grown = false;
    const readBack: unknown[][] = [];
    each(storage, (e) => {
      if (!grown) {
        grown = true;
        spawnMany(storage, 10);
      }
      e.EachTestMixed.on = !e.EachTestMixed.on;
      e.EachTestMixed.w += 1;
      e.EachTestMixed.s -= 1;
      e.EachTestMixed.f *= 2;
      e.EachTestMixed.label += "!";
      readBack.push([
        e.EachTestMixed.on,
        e.EachTestMixed.w,
        e.EachTestMixed.s,
        e.EachTestMixed.f,
        e.EachTestMixed.label,
      ]);
    });

    expect(readBack).toStrictEqual(Array.from({ length: 8 }, () => [true, 4, -3, 3, "n!"]));
    expect(
      ids.map((id) => [get(storage, id, Mixed.w), get(storage, id, Mixed.label)]),
    ).toStrictEqual(Array.from({ length: 8 }, () => [4, "n!"]));
  });

  it("spawned entities mid-pass are not visited in current pass", () => {
    const world = createWorld();
    const Arch = archetype([Position]);
    const storage = register(world, Arch);

    const id1 = spawn(storage, { EachTestPosition: { x: 1, y: 0 } });
    const id2 = spawn(storage, { EachTestPosition: { x: 2, y: 0 } });

    const visitedIds: number[] = [];
    each(storage, (e) => {
      visitedIds.push(e.id);
      // Backward iteration passes the append point first
      spawn(storage, { EachTestPosition: { x: 99, y: 0 } });
    });

    expect(visitedIds).toHaveLength(2);
    expect(visitedIds).toContain(id1);
    expect(visitedIds).toContain(id2);
  });

  it("boolean fields read/write through the view", () => {
    const world = createWorld();
    const { EachTestFlag: Flag } = components({
      EachTestFlag: { enabled: false },
    });
    const Arch = archetype([Position, Flag]);
    const storage = register(world, Arch);

    const id = spawn(storage, { EachTestFlag: { enabled: true } });

    let readEnabled = false;
    each(storage, (e) => {
      readEnabled = e.EachTestFlag.enabled;
      e.EachTestFlag.enabled = false;
    });

    expect(readEnabled).toBe(true);
    expect(get(storage, id, Flag.enabled)).toBe(false);
  });
});

describe("each — ops on the current entity", () => {
  const { EachTestArmor: Armor } = components({ EachTestArmor: { hp: 5 } });

  /** A world and its storage of four rows whose x is 1 to 4, each wearing armor. */
  function createArmored() {
    const world = createWorld();
    const storage = register(world, archetype([Position], [Armor]));
    for (const x of [1, 2, 3, 4]) {
      spawn(storage, { EachTestPosition: { x }, EachTestArmor: {} });
    }
    return { world, storage };
  }

  it("enable errors for a relation a cast hides #checked", () => {
    const Bond = relation("EachTestBond");
    const hidden = Bond as unknown as typeof Armor;
    const { storage } = createArmored();

    expect(() => {
      each(storage, (e) => {
        enable(storage, e.id, hidden);
      });
    }).toThrow(/EachTestBond.*link\(\)/u);
  });

  it("set errors for a component its own value disables #checked", () => {
    const { storage } = createArmored();

    // The scan in tests/integration/unstripped.test.ts needs a module of this suite whose output
    // holds a not-enabled guard, and this call compiles to the only one.
    expect(() => {
      each(storage, { all: [Armor] }, (e) => {
        set(storage, e.id, Armor.hp, (disable(storage, e.id, Armor), 7));
      });
    }).toThrow(/EachTestArmor.*not enabled/u);
  });

  it.each([
    { label: "a pass", filter: {} },
    { label: "a filtered pass", filter: { all: [Armor] as const } },
  ])("$label that assigns a slot leaves later passes reading the columns", ({ filter }) => {
    const { storage } = createArmored();
    const readXs = (): number[] => {
      const xs: number[] = [];
      each(storage, filter, (e) => {
        xs.push(e.EachTestPosition.x);
      });
      return xs;
    };

    expect(() => {
      each(storage, filter, (view) => {
        (view as { EachTestPosition: object }).EachTestPosition = { x: 99, y: 99 };
      });
    }).toThrow(TypeError);

    expect(readXs()).toStrictEqual([4, 3, 2, 1]);
  });

  it("a pass visits every entity once when some despawn themselves", () => {
    const { storage } = createArmored();

    let visited = "";
    each(storage, (e) => {
      visited += `${e.EachTestPosition.x};`;
      if (e.EachTestPosition.x % 2 === 1) despawn(storage, e.id);
    });

    expect(visited).toBe("4;3;2;1;");
    expect(storage.n).toBe(2);
  });

  it("a filtered pass visits every match once when some despawn themselves", () => {
    const { world, storage } = createArmored();

    let visited = "";
    each(storage, { all: [Armor] }, (e) => {
      visited += `${e.EachTestPosition.x};`;
      if (e.EachTestPosition.x % 2 === 1) despawn(world, e.id);
    });

    expect(visited).toBe("4;3;2;1;");
    expect(storage.n).toBe(2);
  });
});

describe("each — multi-storage", () => {
  const { EachMultiStunned: Stunned } = components({ EachMultiStunned: {} });

  /** A world and two of its storages that share positions and an optional tag. */
  function createTwoStorages() {
    const world = createWorld();
    const posOnly = register(world, archetype([Position], [Stunned]));
    const posVel = register(world, archetype([Position, Velocity], [Stunned]));
    return { world, posOnly, posVel };
  }

  it("visits every row of each storage in turn", () => {
    const { posOnly, posVel } = createTwoStorages();
    const a1 = spawn(posOnly);
    const a2 = spawn(posOnly);
    const b1 = spawn(posVel);

    const visited: number[] = [];
    each([posOnly, posVel], (e) => {
      visited.push(e.id);
    });

    expect(visited).toStrictEqual([a2, a1, b1]);
  });

  it("applies per-storage filter resolution across storages", () => {
    const { posOnly, posVel } = createTwoStorages();
    const a1 = spawn(posOnly, { EachMultiStunned: true });
    spawn(posOnly);
    const b1 = spawn(posVel, { EachMultiStunned: true });
    spawn(posVel);

    const visited: number[] = [];
    each([posOnly, posVel], { all: [Stunned] }, (e) => {
      visited.push(e.id);
    });

    expect(visited).toStrictEqual([a1, b1]);
  });

  it("skips a storage that can never match the filter", () => {
    const { posOnly, posVel } = createTwoStorages();
    spawn(posOnly);
    const b1 = spawn(posVel);

    // Velocity is absent from posOnly: that whole storage is skipped.
    const visited: number[] = [];
    each([posOnly, posVel], { all: [Velocity] }, (e) => {
      visited.push(e.id);
    });

    expect(visited).toStrictEqual([b1]);
  });

  it("supports nested multi-storage iteration", () => {
    const { posOnly, posVel } = createTwoStorages();
    const a1 = spawn(posOnly);
    const b1 = spawn(posVel);

    const pairs: [number, number][] = [];
    each([posOnly, posVel], (outer) => {
      each([posOnly, posVel], (inner) => {
        pairs.push([outer.id, inner.id]);
      });
    });

    expect(pairs).toStrictEqual([
      [a1, a1],
      [a1, b1],
      [b1, a1],
      [b1, b1],
    ]);
  });
});

describe("each — argument validation", () => {
  it("errors on a filter with a missing callback", () => {
    const world = createWorld();
    const storage = register(world, archetype([Position]));
    spawn(storage);

    expect(() => {
      // @ts-expect-error the callback is required — runtime validates too
      each(storage, [Position]);
    }).toThrow("invalid each arguments");
  });

  it("errors on a non-object second argument", () => {
    const world = createWorld();
    const storage = register(world, archetype([Position]));
    spawn(storage);

    expect(() => {
      // @ts-expect-error a number is neither a filter nor a callback
      each(storage, 42, () => {});
    }).toThrow("invalid each arguments");
  });
});
