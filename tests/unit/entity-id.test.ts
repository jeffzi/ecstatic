import { describe, expect, it } from "vitest";

import {
  assertEntityIndex,
  entityGen,
  entityIndex,
  initialEntityId,
  MAX_GEN,
  MAX_INDEX,
} from "../../src/ecstatic/entity-id.js";

describe("generational IDs", () => {
  it("keeps the id at the highest index and generation below 2^30", () => {
    const highestIndex = MAX_INDEX - 1;
    const highestGen = MAX_GEN - 1;

    const eid = highestGen * MAX_INDEX + highestIndex;

    expect(eid).toBe(2 ** 30 - 1);
    expect(entityIndex(eid)).toBe(highestIndex);
    expect(entityGen(eid)).toBe(highestGen);
  });

  it("initial_entity_id packs gen=1 for a fresh slot", () => {
    const index = 42;
    const eid = initialEntityId(index);
    expect(entityIndex(eid)).toBe(index);
    expect(entityGen(eid)).toBe(1);
  });

  it("rejects fresh entity indices at the derived index limit", () => {
    expect(() => {
      assertEntityIndex(MAX_INDEX - 1);
    }).not.toThrow();

    expect(() => {
      assertEntityIndex(MAX_INDEX);
    }).toThrow(new RegExp(String(MAX_INDEX - 1)));
  });
});
