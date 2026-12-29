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

  describe("when the optionals mix relations and plain components", () => {
    const Rel = relation("EnDisTd_RecRel");
    const relStorage = register(world, archetype([Position], [Shield, Stunned, Rel]));
    const relId = spawn(relStorage);

    it("rejects a relation in the record form, whatever its entry", () => {
      // @ts-expect-error relations are toggled via link()/unlink()
      enable(relStorage, relId, { EnDisTd_RecRel: { target: relId } });
      // @ts-expect-error relations are toggled via link()/unlink()
      enable(relStorage, relId, { EnDisTd_RecRel: true });
      // @ts-expect-error relations are toggled via link()/unlink()
      enable(relStorage, relId, { EnDisTd_RecRel: false });
    });

    it("rejects a relation beside a plain optional in the record form", () => {
      // @ts-expect-error relations are toggled via link()/unlink()
      enable(relStorage, relId, { Shield: true, EnDisTd_RecRel: { target: relId } });
    });

    it("rejects a relation in a record held in a variable", () => {
      const overrides = { Shield: true, EnDisTd_RecRel: { target: relId } };

      // @ts-expect-error relations are toggled via link()/unlink()
      enable(relStorage, relId, overrides);
    });

    it("accepts the plain optionals in the record form", () => {
      enable(relStorage, relId, { Shield: { hp: 75 }, Stunned: false });
    });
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

  describe("when the optionals mix relations and plain components", () => {
    const Rel = relation("EnDisTd_ManyRel");
    const relStorage = register(world, archetype([Position], [Shield, Stunned, Rel]));
    const relId = spawn(relStorage);

    it("rejects a relation in the ids form, whatever its entry", () => {
      // @ts-expect-error relations are toggled via link()/unlink()
      enableMany(relStorage, [relId], { EnDisTd_ManyRel: { target: relId } });
      // @ts-expect-error relations are toggled via link()/unlink()
      enableMany(relStorage, [relId], { EnDisTd_ManyRel: true });
      // @ts-expect-error relations are toggled via link()/unlink()
      enableMany(relStorage, [relId], { EnDisTd_ManyRel: false });
      // @ts-expect-error relations are toggled via link()/unlink()
      enableMany(relStorage, [relId], { Shield: true, EnDisTd_ManyRel: { target: relId } });
    });

    it("rejects a relation in the all-rows form, whatever its entry", () => {
      // @ts-expect-error relations are toggled via link()/unlink()
      enableMany(relStorage, { EnDisTd_ManyRel: { target: relId } });
      // @ts-expect-error relations are toggled via link()/unlink()
      enableMany(relStorage, { EnDisTd_ManyRel: true });
      // @ts-expect-error relations are toggled via link()/unlink()
      enableMany(relStorage, { EnDisTd_ManyRel: false });
      // @ts-expect-error relations are toggled via link()/unlink()
      enableMany(relStorage, { Shield: true, EnDisTd_ManyRel: { target: relId } });
    });

    it("rejects a relation in a record held in a variable", () => {
      const overrides = { Shield: true, EnDisTd_ManyRel: { target: relId } };

      // @ts-expect-error relations are toggled via link()/unlink()
      enableMany(relStorage, [relId], overrides);
      // @ts-expect-error relations are toggled via link()/unlink()
      enableMany(relStorage, overrides);
    });

    it("accepts the plain optionals in both forms", () => {
      enableMany(relStorage, [relId], { Shield: { hp: 75 }, Stunned: false });
      enableMany(relStorage, { Shield: { hp: 75 }, Stunned: false });
    });
  });

  it("rejects the empty tuple in disableMany", () => {
    // @ts-expect-error at least one component is required
    disableMany(storage, [id], []);
    // @ts-expect-error at least one component is required
    disableMany(storage, []);
  });
});
