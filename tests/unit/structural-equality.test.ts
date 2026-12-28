import { describe, expect, it } from "vitest";

import { structurallyEqual } from "../../src/ecstatic/structural-equality.js";

describe("structurallyEqual", () => {
  describe("when both values hold the same content in different containers", () => {
    it.each([
      { kind: "nested arrays", build: () => [[1, 2], [3]] },
      { kind: "records inside an array", build: () => [{ x: 1, y: [2] }] },
      { kind: "Dates", build: () => new Date(1000) },
      { kind: "Maps of containers", build: () => new Map([["a", [1]]]) },
      { kind: "Sets", build: () => new Set([1, 2]) },
    ])("returns true for $kind", ({ build }) => {
      expect(structurallyEqual(build(), build())).toBe(true);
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
      { difference: "an empty array stands against an empty record", a: [], b: {} },
    ])("returns false when $difference", ({ a, b }) => {
      expect(structurallyEqual(a, b)).toBe(false);
    });
  });
});
