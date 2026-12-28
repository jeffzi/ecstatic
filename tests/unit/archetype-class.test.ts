import { describe, expect, it } from "vitest";

import {
  Archetype,
  archetype,
  components,
  createWorld,
  getStorage,
  register,
} from "../../src/ecstatic/index.js";

const { ArchClass_Position: Position } = components({ ArchClass_Position: { x: 0, y: 0 } });
const { ArchClass_Health: Health } = components({ ArchClass_Health: { hp: 100 } });
const { ArchClass_Frozen: Frozen } = components({ ArchClass_Frozen: {} });

class Ship extends Archetype([Position, Health], [Frozen]) {}

/**
 * Archetype-class constructors take one `never` parameter, so `new Ship()` is a
 * compile error. A caller can still cast past that guard; this produces the
 * argument such a caller would pass, so the runtime guard stays exercised.
 */
const circumventCompileTimeGuard = (): never => undefined as never;

describe("Archetype", () => {
  describe("when an archetype class is constructed", () => {
    it("throws", () => {
      expect(() => new Ship(circumventCompileTimeGuard())).toThrow(
        /archetype classes are declarations/,
      );
    });
  });

  describe("when a declaration exposes its component lists", () => {
    it("shares the tuples of the canonical descriptor", () => {
      const canonical = archetype([Position, Health], [Frozen]);

      expect(Ship.components).toBe(canonical.components);
      expect(Ship.optionals).toBe(canonical.optionals);
    });
  });
});

describe("register", () => {
  describe("when given an archetype class", () => {
    it("returns the storage of the equivalent descriptor form", () => {
      const world = createWorld();
      const fromClass = register(world, Ship);

      const fromDescriptor = register(world, archetype([Position, Health], [Frozen]));

      expect(fromDescriptor).toBe(fromClass);
    });
  });

  describe("when given an archetype declaration that is not a direct subclass", () => {
    it("throws on a factory return that was never subclassed", () => {
      const world = createWorld();
      const Bare = Archetype([Position]);

      expect(() => register(world, Bare)).toThrow(/Archetype\(\) result must be subclassed/);
    });

    it("throws on a subclass of a declared archetype class", () => {
      const world = createWorld();
      class Boat extends Ship {}

      expect(() => register(world, Boat)).toThrow(/must extend Archetype\(\) directly/);
    });
  });
});

describe("getStorage", () => {
  describe("when given an archetype class", () => {
    it("returns the storage registered from that class", () => {
      const world = createWorld();
      const ships = register(world, Ship);

      const retrieved = getStorage(world, Ship);

      expect(retrieved).toBe(ships);
    });
  });
});
