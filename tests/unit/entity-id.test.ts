import { describe, expect, it } from "vitest";

import {
  assertEntityIndex,
  entityIndex,
  initialEntityId,
  MAX_GEN,
  MAX_INDEX,
  OVERFLOW_MSG,
} from "../../src/ecstatic/entity-id.js";
import { entityGen } from "../entity-generation.js";

describe("generational IDs", () => {
  it("keeps the id at the highest index and generation below 2^30", () => {
    const highestIndex = MAX_INDEX - 1;
    const highestGen = MAX_GEN - 1;

    const eid = highestGen * MAX_INDEX + highestIndex;

    expect(eid).toBe(2 ** 30 - 1);
    expect(entityIndex(eid)).toBe(highestIndex);
    expect(entityGen(eid)).toBe(highestGen);
  });

  it("initialEntityId packs generation 1 for a fresh slot", () => {
    const index = 42;

    const eid = initialEntityId(index);

    expect(entityIndex(eid)).toBe(index);
    expect(entityGen(eid)).toBe(1);
  });

  it("accepts the highest entity index", () => {
    expect(() => {
      assertEntityIndex(MAX_INDEX - 1);
    }).not.toThrow();
  });

  it("rejects the entity index past the highest", () => {
    expect(() => {
      assertEntityIndex(MAX_INDEX);
    }).toThrow(OVERFLOW_MSG);
  });
});
