import { describe, expect, it } from "vitest";

import { ERROR_STALE_ENTITY_ID } from "../../src/ecstatic/entity/resolve.js";
import {
  alive,
  archetype,
  components,
  createWorld,
  despawn,
  destroyWorld,
  type EntityId,
  get,
  getStorage,
  has,
  register,
  spawn,
} from "../../src/ecstatic/index.js";
import { ERROR_WORLD_DESTROYED } from "../../src/ecstatic/world.js";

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
  });

  it("detaches every storage", () => {
    const world = createWorld();
    const storage1 = register(world, archetype([Position]));
    const storage2 = register(world, archetype([Position, Velocity]));

    destroyWorld(world);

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

  it("is a no-op when called twice", () => {
    const world = createWorld();
    register(world, archetype([Position]));

    destroyWorld(world);

    expect(() => {
      destroyWorld(world);
    }).not.toThrow();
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

    expect(() => has(world, ZERO, Position)).toThrow(ERROR_STALE_ENTITY_ID);
    expect(() => get(world, ZERO, Position.x)).toThrow(ERROR_STALE_ENTITY_ID);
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
    }).toThrow(ERROR_WORLD_DESTROYED);
  });

  it("getStorage errors on destroyed world", () => {
    const world = createWorld();
    const Arch = archetype([Position]);
    const storage = register(world, Arch);

    destroyWorld(world);

    expect(() => {
      getStorage(world, storage.archetype);
    }).toThrow(ERROR_WORLD_DESTROYED);
  });
});
