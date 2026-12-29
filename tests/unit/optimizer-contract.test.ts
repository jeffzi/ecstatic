import { assert, describe, expect, it } from "vitest";

import { resolveFilter, TRIVIAL_MATCHER } from "../../src/ecstatic/filter.js";
import {
  archetype,
  component,
  components,
  createWorld,
  despawn,
  each,
  ref,
  register,
  spawn,
  spawnMany,
  u8,
} from "../../src/ecstatic/index.js";
import { type Matcher, matcherFor } from "../../src/ecstatic/matcher.js";
import type { TypedArray } from "../../src/ecstatic/world.js";

const {
  ContractPosition: Position,
  ContractMarked: Marked,
  ContractShield: Shield,
  ContractStunned: Stunned,
  ContractOnFire: OnFire,
  ContractCargo: Cargo,
  ContractAbsent: Absent,
} = components({
  ContractPosition: { x: 0, y: 0 },
  ContractMarked: {},
  ContractShield: { hp: 0 },
  ContractStunned: {},
  ContractOnFire: {},
  ContractCargo: { weight: 0, owner: ref() },
  ContractAbsent: {},
});
const Hull = component("ContractHull", { crew: u8(0) });

const Ship = archetype([Position, Marked], [Shield, Stunned, OnFire]);

/** A fresh world holding one registered storage of the `Ship` archetype. */
function createShipStorage() {
  return register(createWorld(), Ship);
}

type ShipStorage = ReturnType<typeof createShipStorage>;

const noop = () => {};

/** A spawn count that fills a storage past its initial capacity of 8. */
const GROWTH_BATCH = 20;

describe("per-component storage alias", () => {
  it.each([
    { kind: "a required component with fields", comp: Position, name: "ContractPosition" },
    { kind: "an optional component with fields", comp: Shield, name: "ContractShield" },
  ])("is the storage's SoA record for $kind, before and after growth", ({ comp, name }) => {
    const storage = createShipStorage();
    const record = storage.columns.get(comp);

    spawnMany(storage, GROWTH_BATCH);

    assert(record != null);
    expect(Reflect.get(storage, name)).toBe(record);
    expect(storage.columns.get(comp)).toBe(record);
  });

  it("gives a required tag a record with no fields", () => {
    const storage = createShipStorage();

    const record = storage.columns.get(Marked);

    expect(record).toStrictEqual({});
  });

  it("gives an optional tag neither a record nor an alias", () => {
    const storage = createShipStorage();

    const record = storage.columns.get(Stunned);

    expect(record).toBeUndefined();
    expect(Object.hasOwn(storage, "ContractStunned")).toBe(false);
  });
});

describe("component presence by name", () => {
  /** What generated code reads of the component `name` on `storage`: presence bit and SoA record. */
  function presenceOf(storage: ShipStorage, name: string) {
    const descriptor = storage.componentByName.get(name);
    return {
      descriptor,
      bit: descriptor === undefined ? undefined : storage.optionalBitLookup.get(descriptor),
      hasRecord: Object.hasOwn(storage, name),
    };
  }

  it("gives a required component its descriptor, a record and no bit", () => {
    const storage = createShipStorage();

    const presence = presenceOf(storage, "ContractPosition");

    expect(presence).toStrictEqual({ descriptor: Position, bit: undefined, hasRecord: true });
  });

  it.each([
    { name: "ContractShield", descriptor: Shield, enable: { ContractShield: { hp: 1 } } },
    { name: "ContractStunned", descriptor: Stunned, enable: { ContractStunned: true as const } },
  ])(
    "gives the optional $name its descriptor and the bit of a row that enables it alone",
    ({ name, descriptor, enable }) => {
      const storage = createShipStorage();
      spawn(storage, enable);

      const presence = presenceOf(storage, name);

      expect(presence.descriptor).toBe(descriptor);
      expect(presence.bit).toBe(storage.mask[0]);
      expect(presence.bit).not.toBe(0);
    },
  );

  it("gives no descriptor for a component the storage lacks", () => {
    const storage = createShipStorage();

    const presence = presenceOf(storage, "ContractAbsent");

    expect(presence).toStrictEqual({ descriptor: undefined, bit: undefined, hasRecord: false });
  });
});

describe("SoA record across growth", () => {
  /** A Cargo and Hull storage holding one entity. */
  function arrangePopulatedStorage() {
    const storage = register(createWorld(), archetype([Cargo, Hull]));
    spawn(storage, { ContractCargo: { weight: 7 }, ContractHull: { crew: 3 } });
    return storage;
  }

  /** The typed-array column `field` of `comp` on `storage`, failing the test when it is not one. */
  function typedColumnOf(
    storage: ReturnType<typeof arrangePopulatedStorage>,
    comp: typeof Cargo | typeof Hull,
    field: string,
  ): TypedArray {
    const column = storage.columns.get(comp)?.[field];
    assert(ArrayBuffer.isView(column) && !(column instanceof DataView), `${field} is not typed`);
    return column;
  }

  it.each([
    { kind: "a number field", comp: Cargo, field: "weight" },
    { kind: "a width-marked field", comp: Hull, field: "crew" },
  ])(
    "replaces $kind with a new array of its type holding the pre-growth values",
    ({ comp, field }) => {
      const storage = arrangePopulatedStorage();
      const before = typedColumnOf(storage, comp, field);
      const valuesBefore = Array.from(before);

      spawnMany(storage, GROWTH_BATCH);
      const after = typedColumnOf(storage, comp, field);

      expect(after.constructor).toBe(before.constructor);
      expect(after.length).toBeGreaterThan(before.length);
      expect(Array.from(after).slice(0, before.length)).toStrictEqual(valuesBefore);
      expect(valuesBefore[0]).not.toBe(0);
    },
  );

  it("keeps plain-array fields as the same array objects", () => {
    const storage = arrangePopulatedStorage();
    const ownerBefore = storage.columns.get(Cargo)?.["owner"];

    spawnMany(storage, GROWTH_BATCH);
    const ownerAfter = storage.columns.get(Cargo)?.["owner"];

    assert(Array.isArray(ownerBefore));
    expect(ownerAfter).toBe(ownerBefore);
  });
});

describe("matcher identity", () => {
  /** The mask triple selecting rows that carry the optional Stunned tag. */
  function stunnedMasks(storage: ShipStorage) {
    const bit = storage.optionalBitLookup.get(Stunned);
    assert(bit != null);
    return { allMask: bit, anyMask: 0, noneMask: 0 };
  }

  it("replaces the matched array on the same matcher object when the storage grows", () => {
    const storage = createShipStorage();
    spawn(storage, { ContractStunned: true });
    spawn(storage);
    const { allMask, anyMask, noneMask } = stunnedMasks(storage);
    const matcher = matcherFor(storage, allMask, anyMask, noneMask);

    spawnMany(storage, GROWTH_BATCH);

    expect(matcherFor(storage, allMask, anyMask, noneMask)).toBe(matcher);
    expect(matcher.matched.length).toBe(storage.entities.length);
    expect(Array.from(matcher.matched.subarray(0, 2))).toStrictEqual([1, 0]);
  });

  it.each([
    {
      op: "spawn",
      run: (storage: ShipStorage) => {
        spawn(storage);
      },
    },
    {
      op: "despawn",
      run: (storage: ShipStorage) => {
        despawn(storage, spawn(storage));
      },
    },
    {
      op: "repeated filtered each",
      run: (storage: ShipStorage) => {
        each(storage, { all: [Stunned] }, noop);
        each(storage, { none: [OnFire] }, noop);
        each(storage, { any: [Stunned, OnFire] }, noop);
      },
    },
  ])("keeps every registered matcher across $op", ({ run }) => {
    const storage = createShipStorage();
    spawn(storage);
    each(storage, { all: [Stunned] }, noop);
    each(storage, { none: [OnFire] }, noop);
    const [stunned, notOnFire] = storage.matchers;
    assert(stunned != null && notOnFire != null);

    run(storage);

    expect(storage.matchers).toContain(stunned);
    expect(storage.matchers).toContain(notOnFire);
  });
});

describe("filter resolution", () => {
  /** The matcher selecting rows that carry Stunned and lack OnFire on `storage`. */
  function stunnedNotOnFire(storage: ShipStorage): Matcher {
    const stunned = storage.optionalBitLookup.get(Stunned);
    const onFire = storage.optionalBitLookup.get(OnFire);
    assert(stunned != null && onFire != null);
    return matcherFor(storage, stunned, 0, onFire);
  }

  const filterKinds = [
    {
      kind: "an optional-tag filter",
      makeFilter: () => ({ all: [Stunned], none: [OnFire] }),
      expected: (storage: ShipStorage): Matcher | false => stunnedNotOnFire(storage),
    },
    {
      kind: "a required-only filter",
      makeFilter: () => ({ all: [Position] }),
      expected: (): Matcher | false => TRIVIAL_MATCHER,
    },
    {
      kind: "a filter naming an absent component",
      makeFilter: () => ({ all: [Absent] }),
      expected: (): Matcher | false => false,
    },
  ];
  it.each(filterKinds)("resolves $kind", ({ makeFilter, expected }) => {
    const storage = createShipStorage();

    const result = resolveFilter(storage, makeFilter());

    expect(result).toBe(expected(storage));
  });
});
