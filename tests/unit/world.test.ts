import { assert, describe, expect, it } from "vitest";

import { archetype, components, i32, ref } from "../../src/ecstatic/index.js";
import { createWorld, getStorage, register } from "../../src/ecstatic/world.js";

// Use WorldTest-prefixed names to avoid any collision with other spec files.
const { WorldTestPosition: Position } = components({
  WorldTestPosition: { x: 0, y: 0 },
});
const { WorldTestVelocity: Velocity } = components({
  WorldTestVelocity: { vx: 0, vy: 0 },
});

describe("world", () => {
  it("ignores duplicate registration (idempotent)", () => {
    const world = createWorld();
    const Arch = archetype([Position]);
    const storage1 = register(world, Arch);

    const storage2 = register(world, Arch);

    expect(storage1).toBe(storage2);
  });
});

describe("getStorage", () => {
  it("returns the registered storage", () => {
    const world = createWorld();
    const Arch = archetype([Position]);
    const storage = register(world, Arch);

    const retrieved = getStorage(world, Arch);
    expect(retrieved).toBe(storage);
  });

  it("throws on unregistered archetype in this world", () => {
    const world = createWorld();
    const Arch = archetype([Position]);

    expect(() => {
      getStorage(world, Arch);
    }).toThrow(/archetype not registered in this world/);
  });
});

describe("multi-world register", () => {
  it("allows the same archetype to be registered in two independent worlds", () => {
    const world1 = createWorld();
    const world2 = createWorld();
    const Arch = archetype([Velocity]);

    register(world1, Arch);
    register(world2, Arch);

    const storage1 = getStorage(world1, Arch);
    const storage2 = getStorage(world2, Arch);
    expect(storage1).not.toBe(storage2);
  });
});

describe("column construction", () => {
  it("creates Float64Array columns for plain number fields", () => {
    const { PlainNum: Comp } = components({
      PlainNum: { x: 0 },
    });
    const world = createWorld();
    const Arch = archetype([Comp]);
    const storage = register(world, Arch);

    const soa = storage.columns.get(Comp);
    assert(soa != null);
    const col = soa["x"];
    expect(col).toBeInstanceOf(Float64Array);
  });

  it("creates plain Array for ref fields", () => {
    const { refComp: Comp } = components({
      refComp: { target: ref() },
    });
    const world = createWorld();
    const Arch = archetype([Comp]);
    const storage = register(world, Arch);

    const soa = storage.columns.get(Comp);
    assert(soa != null);
    const col = soa["target"];
    expect(Array.isArray(col)).toBe(true);
  });

  it("respects width markers for TypedArray selection", () => {
    const { i32Comp: Comp } = components({
      i32Comp: { count: i32(0) },
    });
    const world = createWorld();
    const Arch = archetype([Comp]);
    const storage = register(world, Arch);

    const soa = storage.columns.get(Comp);
    assert(soa != null);
    const col = soa["count"];
    expect(col).toBeInstanceOf(Int32Array);
  });
});

describe("optional components with fields", () => {
  it("creates columns for optional components with data fields", () => {
    const { OptionalComp: Opt } = components({
      OptionalComp: { optVal: 0 },
    });
    const world = createWorld();
    const Arch = archetype([Position], [Opt]);
    const storage = register(world, Arch);

    const optCol = storage.columns.get(Opt);
    expect(optCol?.["optVal"]).toBeInstanceOf(Float64Array);
  });
});
