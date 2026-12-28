import { describe, expect, it } from "vitest";

import { entityIndex } from "../../../src/ecstatic/entity-id.js";
import {
  archetype,
  components,
  createWorld,
  despawn,
  despawnMany,
  type EntityId,
  getSources,
  link,
  register,
  relation,
  spawn,
  type Storage,
} from "../../../src/ecstatic/index.js";

const { DRSpec_Comp, DRSpec_Comp2 } = components({
  DRSpec_Comp: { x: 0 },
  DRSpec_Comp2: { y: 0 },
});

describe("despawn reverse-map cleanup", () => {
  it("source despawn removes its entry from the target's reverse map", () => {
    const Rel = relation("DespawnRevClean_Link");
    const world = createWorld();
    const simple = register(world, archetype([DRSpec_Comp]));
    const storage = register(world, archetype([DRSpec_Comp, Rel]));

    const target = spawn(simple);
    const source1 = spawn(storage, { DespawnRevClean_Link: { target } });
    const source2 = spawn(storage, { DespawnRevClean_Link: { target } });

    expect(getSources(world, Rel, target).length).toBe(2);

    despawn(storage, source1);

    expect(getSources(world, Rel, target)).toStrictEqual([source2]);
  });
});

describe("despawnMany reverse-map cleanup", () => {
  it("ids form removes only the despawned sources", () => {
    const Rel = relation("DMRevCleanIds_Rel");
    const world = createWorld();
    const simple = register(world, archetype([DRSpec_Comp2]));
    const storage = register(world, archetype([DRSpec_Comp, Rel]));

    const target = spawn(simple);
    const source1 = spawn(storage, { DMRevCleanIds_Rel: { target } });
    const source2 = spawn(storage, { DMRevCleanIds_Rel: { target } });
    const source3 = spawn(storage, { DMRevCleanIds_Rel: { target } });

    despawnMany(storage, [source1, source3]);

    expect(getSources(world, Rel, target)).toStrictEqual([source2]);
  });

  it.each([
    {
      form: "without ids",
      name: "DMRevCleanTargetAll_Rel",
      despawnTarget: (storage: Storage) => {
        despawnMany(storage);
      },
    },
    {
      form: "with ids",
      name: "DMRevCleanTargetIds_Rel",
      despawnTarget: (storage: Storage, target: EntityId) => {
        despawnMany(storage, [target]);
      },
    },
  ])("removes the reverse bucket of a despawned target when called $form", (row) => {
    const Rel = relation(row.name);
    const world = createWorld();
    const simple = register(world, archetype([DRSpec_Comp2]));
    const storage = register(world, archetype([DRSpec_Comp], [Rel]));
    const target = spawn(simple);
    link(world, spawn(storage), Rel, target);
    link(world, spawn(storage), Rel, target);

    row.despawnTarget(simple, target);

    // Only the slot's next occupant can still reach a bucket left behind.
    const occupant = spawn(simple);

    expect(entityIndex(occupant)).toBe(entityIndex(target));
    expect(getSources(world, Rel, occupant)).toStrictEqual([]);
  });

  it("no-ids form removes linked optional relations from the reverse map", () => {
    const Rel = relation("DMRevCleanOpt_Rel");
    const world = createWorld();
    const simple = register(world, archetype([DRSpec_Comp2]));
    const storage = register(world, archetype([DRSpec_Comp], [Rel]));

    const target = spawn(simple);
    const source1 = spawn(storage);
    const source2 = spawn(storage);

    link(world, source1, Rel, target);
    link(world, source2, Rel, target);

    despawnMany(storage);

    expect(getSources(world, Rel, target)).toStrictEqual([]);
  });

  it("world no-ids form resets the reverse map and re-initializes relation entries", () => {
    const Rel = relation("DMWorldReset_Rel");
    const world = createWorld();
    const simple = register(world, archetype([DRSpec_Comp2]));
    const storage = register(world, archetype([DRSpec_Comp], [Rel]));

    const target = spawn(simple);
    const source = spawn(storage);
    link(world, source, Rel, target);

    despawnMany(world);

    // link still works after the reset: the per-relation entries were re-created
    const newTarget = spawn(simple);
    const newSource = spawn(storage);
    link(world, newSource, Rel, newTarget);

    expect(getSources(world, Rel, newTarget)).toStrictEqual([newSource]);
  });

  it("cascade recipe: getSources → despawn target → despawnMany children", () => {
    const ChildOf = relation("CascadeChildOf");
    const world = createWorld();
    const parents = register(world, archetype([DRSpec_Comp2]));
    const children = register(world, archetype([DRSpec_Comp, ChildOf]));

    const parent = spawn(parents);
    spawn(children, { CascadeChildOf: { target: parent } });
    spawn(children, { CascadeChildOf: { target: parent } });

    const orphans = getSources(world, ChildOf, parent);
    despawn(parents, parent);
    despawnMany(world, orphans);

    expect(children.n).toBe(0);
  });
});
