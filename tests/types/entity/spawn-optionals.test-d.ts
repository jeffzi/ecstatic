import { describe, it } from "vitest";

import { archetype, createWorld, register, spawn } from "../../../src/ecstatic/index.js";
import { OnFire, Position, Shield } from "../_fixtures.js";

describe("spawn optional overrides", () => {
  const world = createWorld();
  const storage = register(world, archetype([Position, OnFire], [Shield]));

  it("accepts the true/false/record grammar on a data optional", () => {
    spawn(storage, { Shield: true });
    spawn(storage, { Shield: false });
    spawn(storage, { Shield: { hp: 75 } });
  });

  it("narrows a required tag override to literal true", () => {
    spawn(storage, { OnFire: true });
    // @ts-expect-error required tags accept only `true`
    spawn(storage, { OnFire: {} });
    // @ts-expect-error required components cannot be disabled at spawn
    spawn(storage, { OnFire: false });
  });

  it("rejects a record that does not match the fields of an optional", () => {
    // @ts-expect-error "wrong" is not a field of Shield
    spawn(storage, { Shield: { wrong: 1 } });
    // @ts-expect-error string is not assignable to number
    spawn(storage, { Shield: { hp: "oops" } });
  });
});
