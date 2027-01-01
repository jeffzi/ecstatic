import { describe, expect, it } from "vitest";

import { ERROR_OPTIONAL_CHECK_EMPTY } from "../../../src/ecstatic/entity/has.js";
import { ERROR_STALE_ENTITY_ID } from "../../../src/ecstatic/entity/resolve.js";
import {
  archetype,
  components,
  createWorld,
  despawn,
  enable,
  has,
  hasAny,
  register,
  spawn,
} from "../../../src/ecstatic/index.js";

const { HasPosition: Position } = components({ HasPosition: { x: 0, y: 0 } });
const { HasStunned: Stunned } = components({ HasStunned: {} });
const { HasOnFire: OnFire } = components({ HasOnFire: {} });

/** A world and its storage of positions with one optional tag. */
function createStunnedStorage() {
  const world = createWorld();
  const storage = register(world, archetype([Position], [Stunned]));
  return { world, storage };
}

/** A world and its storage of positions with two optional tags. */
function createStunnedOnFireStorage() {
  const world = createWorld();
  const storage = register(world, archetype([Position], [Stunned, OnFire]));
  return { world, storage };
}

describe("has", () => {
  it("returns false when only one of multiple components is enabled", () => {
    const { storage } = createStunnedOnFireStorage();
    const id = spawn(storage);

    enable(storage, id, Stunned);

    expect(has(storage, id, [Stunned, OnFire])).toBe(false);
  });

  it("returns true when all requested components are enabled", () => {
    const { storage } = createStunnedOnFireStorage();
    const id = spawn(storage);

    enable(storage, id, Stunned);
    enable(storage, id, OnFire);

    expect(has(storage, id, [Stunned, OnFire])).toBe(true);
  });

  it("errors on stale ID #checked", () => {
    const { storage } = createStunnedStorage();
    const id = spawn(storage);
    despawn(storage, id);

    expect(() => {
      has(storage, id, [Stunned]);
    }).toThrow(ERROR_STALE_ENTITY_ID);
  });

  it.each([
    { form: "single", comp: Position },
    { form: "array", comp: [Position] },
  ])("errors on a non-optional component in the $form form", ({ comp }) => {
    const { storage } = createStunnedStorage();
    const id = spawn(storage);

    expect(() => {
      // @ts-expect-error Position is required, not optional — runtime validates too
      has(storage, id, comp);
    }).toThrow("HasPosition");
  });

  it("errors on an empty component array", () => {
    const { storage } = createStunnedStorage();
    const id = spawn(storage);

    expect(() => {
      // @ts-expect-error the empty tuple is rejected at the type level too
      has(storage, id, []);
    }).toThrow(ERROR_OPTIONAL_CHECK_EMPTY);
  });

  it("returns false for single component (positional form) when not enabled", () => {
    const { storage } = createStunnedStorage();
    const id = spawn(storage);

    expect(has(storage, id, Stunned)).toBe(false);
  });

  it("returns true for single component (positional form) after enable", () => {
    const { storage } = createStunnedStorage();
    const id = spawn(storage);
    enable(storage, id, Stunned);

    expect(has(storage, id, Stunned)).toBe(true);
  });
});

describe("hasAny", () => {
  it("returns false when no optional is enabled", () => {
    const { storage } = createStunnedOnFireStorage();
    const id = spawn(storage);

    expect(hasAny(storage, id, [Stunned, OnFire])).toBe(false);
  });

  it("returns true when at least one optional is enabled", () => {
    const { storage } = createStunnedOnFireStorage();
    const id = spawn(storage);
    enable(storage, id, Stunned);

    expect(hasAny(storage, id, [Stunned, OnFire])).toBe(true);
  });
});

describe("has/hasAny world form", () => {
  it("has dispatches by id to the owning storage", () => {
    const { world, storage } = createStunnedStorage();
    const id = spawn(storage);
    enable(storage, id, Stunned);

    expect(has(world, id, Stunned)).toBe(true);
  });

  it("errors on stale ID #checked", () => {
    const { world, storage } = createStunnedStorage();
    const id = spawn(storage);
    despawn(storage, id);

    expect(() => {
      has(world, id, Stunned);
    }).toThrow(ERROR_STALE_ENTITY_ID);
  });
});
