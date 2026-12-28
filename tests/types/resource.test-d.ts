import { describe, expectTypeOf, it } from "vitest";

import {
  createWorld,
  getResource,
  type Resource,
  resource,
  setResource,
} from "../../src/ecstatic/index.js";

const Score = resource("ResourceTypeTestScore", { value: 0, label: "" });

describe("resource", () => {
  it("brands the ID so raw numbers are rejected", () => {
    const world = createWorld();

    // @ts-expect-error a raw number is not a Resource
    getResource(world, 0);
  });

  it("preserves the literal name and field shape in the brand", () => {
    const Time = resource("Time", { delta: 0 });

    expectTypeOf(Time).toEqualTypeOf<Resource<"Time", { delta: number }>>();
  });
});

describe("getResource", () => {
  it("returns the resource's field record", () => {
    const world = createWorld();

    expectTypeOf(getResource(world, Score)).toEqualTypeOf<{ value: number; label: string }>();
  });
});

describe("setResource", () => {
  it("accepts a partial of the field record", () => {
    const world = createWorld();

    setResource(world, Score, { value: 1 });
  });

  it("rejects a record that does not match the fields", () => {
    const world = createWorld();

    // @ts-expect-error nope is not a field of Score
    setResource(world, Score, { nope: 1 });
    // @ts-expect-error value is a number
    setResource(world, Score, { value: "high" });
  });
});
