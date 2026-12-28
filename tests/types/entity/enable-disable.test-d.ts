import { describe, it } from "vitest";

import type { Storage } from "../../../src/ecstatic/index.js";
import {
  archetype,
  createWorld,
  disable,
  disableMany,
  enable,
  enableMany,
  register,
  relation,
  spawn,
} from "../../../src/ecstatic/index.js";
import { Health, Position, Shield, Stunned } from "../_fixtures.js";

describe("enable/disable typing", () => {
  const world = createWorld();
  const storage = register(world, archetype([Position], [Shield, Stunned]));
  const id = spawn(storage);

  it("accepts the optional components of the archetype", () => {
    enable(storage, id, Shield);
    enable(storage, id, Shield, { hp: 75 });
    enable(storage, id, Stunned);
    disable(storage, id, Shield);
    disable(storage, id, [Shield, Stunned]);
  });

  it("rejects values that do not match the fields", () => {
    // @ts-expect-error "wrong" is not a field of Shield
    enable(storage, id, Shield, { wrong: 1 });
    // @ts-expect-error string is not assignable to number
    enable(storage, id, Shield, { hp: "oops" });
  });

  it("rejects a relation", () => {
    const Rel = relation("EnDisTd_Rel");
    const relStorage = register(world, archetype([Position], [Rel]));
    const relId = spawn(relStorage);

    // @ts-expect-error relations are toggled via link()/unlink()
    enable(relStorage, relId, Rel);
  });

  it("rejects true for a relation in the record form", () => {
    const Rel = relation("EnDisTd_RecRel");
    const relStorage = register(world, archetype([Position], [Shield, Rel]));
    const relId = spawn(relStorage);

    // @ts-expect-error relations are toggled via link()/unlink()
    enable(relStorage, relId, { EnDisTd_RecRel: true });
  });

  it("rejects components that are not optionals of the archetype", () => {
    // @ts-expect-error Position is required, not optional
    enable(storage, id, Position);
    // @ts-expect-error Health is not on this archetype
    enable(storage, id, Health);
    // @ts-expect-error Position is required, not optional
    disable(storage, id, Position);
    // @ts-expect-error Health is not on this archetype
    disable(storage, id, [Health]);
  });

  it("accepts the record form with the tag/data grammar", () => {
    enable(storage, id, { Shield: { hp: 75 }, Stunned: true });
  });

  it("rejects a record naming a component that is not an optional of the archetype", () => {
    // @ts-expect-error Health is not an optional on this archetype
    enable(storage, id, { Health: true });
  });

  it("makes the record form uncallable on a no-optionals storage", () => {
    const bare = register(world, archetype([Position]));
    const bareId = spawn(bare);

    // @ts-expect-error this archetype declares no optionals
    enable(bare, bareId, {});
  });

  it("rejects the empty tuple in the array disable form", () => {
    // @ts-expect-error at least one component is required
    disable(storage, id, []);
  });

  it("falls back to accepting any component on a bare storage", () => {
    const bare: Storage = storage;

    enable(bare, id, Health);
    disable(bare, id, Health);
  });
});

describe("enableMany/disableMany typing", () => {
  const world = createWorld();
  const storage = register(world, archetype([Position], [Shield, Stunned]));
  const id = spawn(storage);

  it("accepts both arities with the record/array grammar", () => {
    enableMany(storage, [id], { Shield: { hp: 75 }, Stunned: true });
    enableMany(storage, { Stunned: false });
    disableMany(storage, [id], [Shield, Stunned]);
    disableMany(storage, [Shield]);
  });

  it("rejects what is not an optional of the archetype", () => {
    // @ts-expect-error Health is not an optional on this archetype
    enableMany(storage, [id], { Health: true });
    // @ts-expect-error Position is required, not optional
    disableMany(storage, [id], [Position]);
    // @ts-expect-error Health is not on this archetype
    disableMany(storage, [Health]);
  });

  it("rejects a field record for a tag", () => {
    // @ts-expect-error tag optionals carry no fields — records are rejected
    enableMany(storage, { Stunned: {} });
  });

  it("rejects the empty tuple in disableMany", () => {
    // @ts-expect-error at least one component is required
    disableMany(storage, [id], []);
    // @ts-expect-error at least one component is required
    disableMany(storage, []);
  });
});
