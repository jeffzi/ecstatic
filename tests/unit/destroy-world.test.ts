import { describe, expect, it } from "vitest";

import {
  alive,
  archetype,
  components,
  despawn,
  destroyWorld,
  type EntityId,
  get,
  getStorage,
  has,
  spawn,
} from "../../src/ecstatic/index.js";
import { createWorld, register } from "../../src/ecstatic/world.js";

const { DestroyWorldTestPosition: Position } = components({
  DestroyWorldTestPosition: { x: 0, y: 0 },
});

const { DestroyWorldTestVelocity: Velocity } = components({
  DestroyWorldTestVelocity: { vx: 0, vy: 0 },
});

describe("destroyWorld", () => {
  it("empties all registered storages", () => {
    const world = createWorld();
    const Arch1 = archetype([Position]);
    const Arch2 = archetype([Position, Velocity]);
    const storage1 = register(world, Arch1);
    const storage2 = register(world, Arch2);

    spawn(storage1);
    spawn(storage1);
    spawn(storage2);
    spawn(storage2);
    spawn(storage2);

    expect(storage1.n).toBe(2);
    expect(storage2.n).toBe(3);

    destroyWorld(world);

    expect(storage1.n).toBe(0);
    expect(storage2.n).toBe(0);
    expect(storage1.world).toBeUndefined();
    expect(storage2.world).toBeUndefined();
  });

  it("invalidates previously alive entity IDs", () => {
    const world = createWorld();
    const Arch = archetype([Position]);
    const storage = register(world, Arch);

    const id = spawn(storage);

    expect(alive(storage, id)).toBe(true);

    destroyWorld(world);

    expect(alive(storage, id)).toBe(false);
  });

  it("world form alive returns false after destroyWorld", () => {
    const world = createWorld();
    const Arch = archetype([Position]);
    const storage = register(world, Arch);
    const id = spawn(storage);

    expect(alive(world, id)).toBe(true);

    destroyWorld(world);

    expect(alive(world, id)).toBe(false);
  });
});

describe("id 0 after destroyWorld", () => {
  // No slot ever issues id 0: the cast fabricates the value of an unset id.
  const ZERO = 0 as EntityId;

  /** A destroyed world whose slot 0 held an entity. */
  function createDestroyedWorld() {
    const world = createWorld();
    spawn(register(world, archetype([Position])));
    destroyWorld(world);
    return world;
  }

  it("is not alive", () => {
    const world = createDestroyedWorld();

    expect(alive(world, ZERO)).toBe(false);
  });

  it("is a no-op to despawn", () => {
    const world = createDestroyedWorld();

    expect(() => {
      despawn(world, ZERO);
    }).not.toThrow();
  });

  it("is stale to has and get #checked", () => {
    const world = createDestroyedWorld();

    expect(() => has(world, ZERO, Position)).toThrow("stale entity ID");
    expect(() => get(world, ZERO, Position.x)).toThrow("stale entity ID");
  });
});

describe("destroyed world guards", () => {
  it("register errors on destroyed world", () => {
    const world = createWorld();
    const Arch = archetype([Position]);
    register(world, Arch);

    destroyWorld(world);

    expect(() => {
      register(world, Arch);
    }).toThrow("world is destroyed");
  });

  it("getStorage errors on destroyed world", () => {
    const world = createWorld();
    const Arch = archetype([Position]);
    const storage = register(world, Arch);

    destroyWorld(world);

    expect(() => {
      getStorage(world, storage.archetype);
    }).toThrow("world is destroyed");
  });

  it("is a no-op when destroyWorld is called twice", () => {
    const world = createWorld();
    const Arch = archetype([Position]);
    register(world, Arch);

    destroyWorld(world);

    expect(() => {
      destroyWorld(world);
    }).not.toThrow();
  });
});
