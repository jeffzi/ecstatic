import { describe, expect, it } from "vitest";

import { structurallyEqual } from "../../src/ecstatic/structural-equality.js";

class TaggedArray extends Array<number> {}
class TaggedMap extends Map<string, number> {}
class TaggedSet extends Set<number> {}
class TaggedDate extends Date {}

class Logger {
  lines: string[] = [];
}

/** Builds a new function on every call, always with the same body. */
function makeHandler(): () => number {
  return () => 42;
}

describe("structurallyEqual", () => {
  describe("when both values hold the same content in different containers", () => {
    it.each([
      { kind: "nested arrays", build: () => [[1, 2], [3]] },
      { kind: "records inside an array", build: () => [{ x: 1, y: [2] }] },
      { kind: "Dates", build: () => new Date(1000) },
      { kind: "Maps of containers", build: () => new Map([["a", [1]]]) },
      { kind: "Sets", build: () => new Set([1, 2]) },
      { kind: "NaN", build: () => Number.NaN },
      { kind: "NaN inside nested containers", build: () => ({ x: [Number.NaN] }) },
      { kind: "invalid Dates", build: () => new Date(Number.NaN) },
    ])("returns true for $kind", ({ build }) => {
      expect(structurallyEqual(build(), build())).toBe(true);
    });
  });

  it("returns true for 0 against -0", () => {
    expect(structurallyEqual(0, -0)).toBe(true);
  });

  describe("when a value compares by identity", () => {
    it.each([
      { kind: "a function", build: makeHandler },
      { kind: "a class instance", build: () => new Logger() },
      { kind: "an Array subclass instance", build: () => TaggedArray.of(1, 2) },
      { kind: "a Map subclass instance", build: () => new TaggedMap([["a", 1]]) },
      { kind: "a Set subclass instance", build: () => new TaggedSet([1]) },
      { kind: "a Date subclass instance", build: () => new TaggedDate(1000) },
    ])("tells $kind from another with the same content", ({ build }) => {
      const value: unknown = build();

      expect(structurallyEqual(value, value)).toBe(true);
      expect(structurallyEqual(value, build())).toBe(false);
    });
  });

  describe("when the content differs", () => {
    // The smaller collection comes first: comparing only its members finds no difference.
    it.each([
      { difference: "an array gains an element", a: [1], b: [1, 2] },
      { difference: "a nested array element differs", a: [[1, 2], [3]], b: [[1, 2], [4]] },
      { difference: "a nested record value differs", a: [{ x: 1 }], b: [{ x: 2 }] },
      { difference: "a record gains a key", a: { x: 1 }, b: { x: 1, y: 2 } },
      {
        difference: "undefined values sit under different record keys",
        a: { x: undefined },
        b: { y: undefined },
      },
      { difference: "two Dates differ", a: new Date(1000), b: new Date(2000) },
      {
        difference: "a Map gains an entry",
        a: new Map([["a", 1]]),
        b: new Map([
          ["a", 1],
          ["b", 2],
        ]),
      },
      { difference: "a Map value differs", a: new Map([["a", 1]]), b: new Map([["a", 2]]) },
      {
        difference: "undefined values sit under different Map keys",
        a: new Map([["a", undefined]]),
        b: new Map([["b", undefined]]),
      },
      { difference: "a Set gains a member", a: new Set([1]), b: new Set([1, 2]) },
      { difference: "a Set member differs", a: new Set([1]), b: new Set([2]) },
    ])("returns false when $difference", ({ a, b }) => {
      expect(structurallyEqual(a, b)).toBe(false);
    });
  });

  describe("when the kinds differ", () => {
    // Both values hold the same content, so only the kind sets them apart.
    it.each([
      { kinds: "an array and a record", a: [], b: {} },
      { kinds: "a Date and a record", a: new Date(0), b: {} },
      { kinds: "a Map and a record", a: new Map(), b: {} },
      { kinds: "a Set and a record", a: new Set(), b: {} },
      { kinds: "an array and a Date", a: [], b: new Date(0) },
      { kinds: "a Map and a Set", a: new Map(), b: new Set() },
      { kinds: "an array and an Array subclass instance", a: [], b: new TaggedArray() },
      { kinds: "a Date and a Date subclass instance", a: new Date(0), b: new TaggedDate(0) },
      { kinds: "a Map and a Map subclass instance", a: new Map(), b: new TaggedMap() },
      { kinds: "a Set and a Set subclass instance", a: new Set(), b: new TaggedSet() },
    ])("returns false for $kinds, in either order", ({ a, b }) => {
      expect(structurallyEqual(a, b)).toBe(false);
      expect(structurallyEqual(b, a)).toBe(false);
    });
  });
});
