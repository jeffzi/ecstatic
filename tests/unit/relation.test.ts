import { assert, describe, expect, it } from "vitest";

import { entityIndex } from "../../src/ecstatic/entity-id.js";
import { ERROR_RELATION_NOT_ON_ARCHETYPE } from "../../src/ecstatic/entity/relation-columns.js";
import { reverseRemove, soleStorage, sourceBucket } from "../../src/ecstatic/entity/reverse-map.js";
import {
  archetype,
  type Component,
  component,
  components,
  createWorld,
  despawn,
  destroyWorld,
  each,
  type EntityId,
  get,
  getSources,
  getTarget,
  register,
  relation,
  spawn,
} from "../../src/ecstatic/index.js";
import { getRelationMeta } from "../../src/ecstatic/relation.js";
import { asMutableDescriptor, type DescriptorView } from "./fixtures.js";

/** Relation-specific extension of {@link DescriptorView} for descriptor-internal assertions. */
interface RelationDescriptorView extends DescriptorView {
  isRelation: boolean;
  constraints: unknown[];
}

/** Casts a relation descriptor to a mutable {@link RelationDescriptorView}, throwing otherwise. */
function rmd(v: unknown): RelationDescriptorView {
  const base = asMutableDescriptor(v);
  if ("isRelation" in base && "constraints" in base) {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- isRelation + constraints presence checked above
    return base as RelationDescriptorView;
  }
  throw new Error(`Expected RelationDescriptorView (isRelation + constraints), got ${typeof v}`);
}

const { RelSpec_Comp } = components({ RelSpec_Comp: { x: 0, y: 0 } });

describe("relation", () => {
  it("stores both constraints and fields for data-carrying constrained relation", () => {
    const Attached = relation("RelSpec_AttachedData", [RelSpec_Comp], {
      offset: 0,
    });
    const meta = rmd(Attached);

    expect(meta.constraints).toStrictEqual([RelSpec_Comp]);
    expect(meta.__ecstatic_fields).toStrictEqual(["offset"]);
    expect(meta.__ecstatic_defaults).toStrictEqual({ offset: 0 });
  });

  it("treats an omitted constraint list as empty", () => {
    const EmptyDefaults = relation("DataOnlyRelSpec_EmptyDefaults", {});

    expect(rmd(EmptyDefaults).__ecstatic_fields).toStrictEqual([]);
    expect(rmd(EmptyDefaults).constraints).toStrictEqual([]);
  });

  it("errors when field named target declared", () => {
    expect(() => {
      // @ts-expect-error target is a reserved relation field name
      relation("RelSpec_TargetField", [], { target: 0 });
    }).toThrow(/'target'.*RelSpec_TargetField/);
  });

  it.each([
    { field: "__proto__", name: "RelSpec_ReservedProto" },
    { field: "__ecstatic_custom", name: "RelSpec_ReservedPrefix" },
    { field: "isRelation", name: "RelSpec_ReservedFlag" },
    { field: "constraints", name: "RelSpec_ReservedList" },
  ])("rejects the reserved field name $field", ({ field, name }) => {
    expect(() => {
      // @ts-expect-error a computed key could be the reserved target
      relation(name, { [field]: 0 });
    }).toThrow(field);
  });

  it("errors on array default that is not ref()", () => {
    expect(() => {
      // @ts-expect-error array defaults are rejected at the type level too
      relation("RelSpec_ArrayDefault", { data: [1] });
    }).toThrow(/object defaults are not supported/);
  });

  it("errors when component name collides with existing relation name", () => {
    relation("RelSpec_SharedNsReverse");

    expect(() => {
      component("RelSpec_SharedNsReverse");
    }).toThrow("RelSpec_SharedNsReverse");
  });

  it("errors when relation name collides with existing component name", () => {
    component("RelSpec_SharedNs");

    expect(() => {
      relation("RelSpec_SharedNs");
    }).toThrow("RelSpec_SharedNs");
  });

  it.each([
    { field: "target", name: "RelSpec_TargetNoRegister" },
    { field: "constructor", name: "RelSpec_InheritedNoRegister" },
  ])("does not register the name when the field name $field is rejected", ({ field, name }) => {
    expect(() => {
      // @ts-expect-error a computed key could be the reserved target
      relation(name, { [field]: 0 });
    }).toThrow(new RegExp(`'${field}'.*${name}`));

    expect(() => relation(name)).not.toThrow();
  });
});

describe("idempotent relation registration", () => {
  it("returns the identical descriptor when constrained data relation re-declared", () => {
    const first = relation("IdempotentRelSpec_Full", [RelSpec_Comp], { weight: 0 });
    const second = relation("IdempotentRelSpec_Full", [RelSpec_Comp], { weight: 0 });

    expect(second).toBe(first);
  });

  describe("when the constraint lists differ", () => {
    const { IdempotentRelSpec_C1: C1, IdempotentRelSpec_C2: C2 } = components({
      IdempotentRelSpec_C1: { a: 0 },
      IdempotentRelSpec_C2: { b: 0 },
    });

    it.each<{ change: string; name: string; first: Component[]; second: Component[] }>([
      { change: "swaps a component", name: "IdempotentRelSpec_Swap", first: [C1], second: [C2] },
      { change: "adds a component", name: "IdempotentRelSpec_Add", first: [], second: [C1] },
      { change: "drops a component", name: "IdempotentRelSpec_Drop", first: [C1], second: [] },
    ])("throws when the re-declaration $change", ({ name, first, second }) => {
      relation(name, first);

      expect(() => {
        relation(name, second);
      }).toThrow(name);
    });
  });

  it("throws on shape conflict when relation fields differ", () => {
    relation("IdempotentRelSpec_FieldConflict", { weight: 0 });

    expect(() => {
      relation("IdempotentRelSpec_FieldConflict", { speed: 0 });
    }).toThrow("IdempotentRelSpec_FieldConflict");
  });
});

describe("when the caller mutates the constraints array after declaring", () => {
  const { MutatedRelSpec_Kept, MutatedRelSpec_Added } = components({
    MutatedRelSpec_Kept: { a: 0 },
    MutatedRelSpec_Added: { b: 0 },
  });

  it("keeps the constraints the relation was declared with", () => {
    const constraints: Component[] = [MutatedRelSpec_Kept];
    const Rel = relation("MutatedRelSpec_Stored", constraints);

    constraints.push(MutatedRelSpec_Added);

    expect(getRelationMeta(Rel)?.constraints).toStrictEqual([MutatedRelSpec_Kept]);
  });

  it("returns the identical descriptor for an identical re-declaration", () => {
    const constraints: Component[] = [MutatedRelSpec_Kept];
    const first = relation("MutatedRelSpec_Redeclared", constraints);
    constraints.push(MutatedRelSpec_Added);

    const second = relation("MutatedRelSpec_Redeclared", [MutatedRelSpec_Kept]);

    expect(second).toBe(first);
  });
});

describe("registering relation archetypes", () => {
  it("destroyWorld resets relation state", () => {
    const Owner = relation("RegRelSpec_Destroy");
    const world = createWorld();
    const storage = register(world, archetype([RelSpec_Comp, Owner]));
    const target = spawn(register(world, archetype([RelSpec_Comp])));
    spawn(storage, { RegRelSpec_Destroy: { target } });

    destroyWorld(world);

    expect(world.reverseMap.size).toBe(0);
    expect(world.relations.length).toBe(0);
    expect(world.maxTargetIndex).toBe(-1);
  });
});

describe("accessing relation targets", () => {
  it("spawn errors when required relation lacks target #checked", () => {
    const Rel = relation("SpawnTargetGuard_Rel");
    const world = createWorld();
    const storage = register(world, archetype([RelSpec_Comp, Rel]));

    expect(() => {
      // @ts-expect-error a required relation must receive a target at spawn
      spawn(storage);
    }).toThrow("required relation SpawnTargetGuard_Rel must receive a target at spawn");
  });
});

describe("optional relation birth-link at spawn", () => {
  it("spawn without optional relation key leaves entity unlinked", () => {
    const OptionalUnlinked = relation("OptionalUnlinked");
    const world = createWorld();
    const storage = register(world, archetype([RelSpec_Comp], [OptionalUnlinked]));
    const simpleStorage = register(world, archetype([RelSpec_Comp]));

    const targetId = spawn(simpleStorage);
    const entityId = spawn(storage);

    expect(getSources(world, OptionalUnlinked, targetId)).toStrictEqual([]);
    const linked: number[] = [];
    each(storage, { all: [OptionalUnlinked] }, (e) => {
      linked.push(e.id);
    });
    expect(linked).toStrictEqual([]);
    expect(getTarget(world, entityId, OptionalUnlinked)).toBeUndefined();
  });

  it("spawn with optional relation and partial data fields", () => {
    const OptionalDataRel = relation("OptionalDataRel", [], { weight: 0, strength: 1 });
    const world = createWorld();
    const storage = register(world, archetype([RelSpec_Comp], [OptionalDataRel]));
    const simpleStorage = register(world, archetype([RelSpec_Comp]));

    const targetId = spawn(simpleStorage);
    const entityId = spawn(storage, { OptionalDataRel: { target: targetId, weight: 5 } });

    expect(get(storage, entityId, OptionalDataRel.weight)).toBe(5);
    expect(get(storage, entityId, OptionalDataRel.strength)).toBe(1);
  });

  it("a recycled slot starts with an optional relation unlinked", () => {
    const OptionalRecycle = relation("OptionalRecycleSentinel");
    const world = createWorld();
    const storage = register(world, archetype([RelSpec_Comp], [OptionalRecycle]));
    const simpleStorage = register(world, archetype([RelSpec_Comp]));

    const targetId = spawn(simpleStorage);
    const first = spawn(storage, { OptionalRecycleSentinel: { target: targetId } });
    despawn(storage, first);
    const second = spawn(storage);

    expect(getTarget(world, second, OptionalRecycle)).toBeUndefined();
  });
});

const BirthLinkAtomic_Rel = relation("BirthLinkAtomic_Rel");

/** World plus a source archetype carrying the optional relation and a plain target archetype. */
function createAtomicFixture() {
  const world = createWorld();
  const storage = register(world, archetype([RelSpec_Comp], [BirthLinkAtomic_Rel]));
  const targetStorage = register(world, archetype([RelSpec_Comp]));
  return { storage, targetStorage, world };
}

type AtomicFixture = ReturnType<typeof createAtomicFixture>;

/**
 * Walks `storage` with the `all: [BirthLinkAtomic_Rel]` matcher.
 *
 * Also doubles as matcher warm-up: calling it during Arrange materializes and
 * refreshes the cached matcher, so a later call exercises the cached path — the
 * one that can observe a stale presence bit left on a recycled row.
 *
 * @param storage - Storage whose rows the matcher walks.
 * @returns Entity ids, in visit order, of rows matching `all: [BirthLinkAtomic_Rel]`.
 */
function visitLinked(storage: AtomicFixture["storage"]): number[] {
  const visited: number[] = [];
  each(storage, { all: [BirthLinkAtomic_Rel] }, (e) => {
    visited.push(e.id);
  });
  return visited;
}

interface InvalidTargetCase {
  readonly label: string;
  readonly error: string;
  readonly makeTarget: (fixture: AtomicFixture) => EntityId;
}

const invalidTargets: InvalidTargetCase[] = [
  {
    error: "stale target ID for relation BirthLinkAtomic_Rel",
    label: "a stale target",
    makeTarget: ({ targetStorage }) => {
      const id = spawn(targetStorage);
      despawn(targetStorage, id);
      return id;
    },
  },
  {
    error: "optional relation BirthLinkAtomic_Rel requires a target value",
    label: "a zero target",
    makeTarget: (): EntityId => {
      // @ts-expect-error 0 is the unlinked sentinel, never a valid entity id
      return 0;
    },
  },
];

describe("checked-mode birth-link validation", () => {
  it.each(invalidTargets)("rejects $label without mutating the world #checked", (testCase) => {
    const fixture = createAtomicFixture();
    const { storage, world } = fixture;
    const target = testCase.makeTarget(fixture);
    const beforeN = storage.n;
    const beforeNextIndex = world.nextIndex;
    const beforeFreeHead = world.freeHead;

    expect(() => {
      spawn(storage, { BirthLinkAtomic_Rel: { target } });
    }).toThrow(testCase.error);

    expect(storage.n).toBe(beforeN);
    expect(world.nextIndex).toBe(beforeNextIndex);
    expect(world.freeHead).toBe(beforeFreeHead);
  });

  it("reuses the recycled slot cleanly after a rejected birth-link spawn #checked", () => {
    const { storage, targetStorage, world } = createAtomicFixture();
    const target = spawn(targetStorage);
    const first = spawn(storage, { BirthLinkAtomic_Rel: { target } });
    visitLinked(storage);
    despawn(storage, first);
    const stale = spawn(targetStorage);
    despawn(targetStorage, stale);

    expect(() => {
      spawn(storage, { BirthLinkAtomic_Rel: { target: stale } });
    }).toThrow("BirthLinkAtomic_Rel");

    const reused = spawn(storage, { BirthLinkAtomic_Rel: { target } });

    expect(entityIndex(reused)).toBe(entityIndex(first));
    expect(storage.n).toBe(1);
    expect(get(storage, reused, BirthLinkAtomic_Rel.target)).toBe(target);
    expect(getSources(world, BirthLinkAtomic_Rel, target)).toStrictEqual([reused]);
    expect(visitLinked(storage)).toStrictEqual([reused]);
  });
});

describe("reverse map maintenance", () => {
  it("a link raises the highest-target watermark and never lowers it", () => {
    const Rel = relation("ReverseMapSpec_Watermark");
    const world = createWorld();
    const storage = register(world, archetype([RelSpec_Comp], [Rel]));
    const simpleStorage = register(world, archetype([RelSpec_Comp]));

    expect(world.maxTargetIndex).toBe(-1);

    const targetA = spawn(simpleStorage);
    const targetB = spawn(simpleStorage);
    spawn(storage, { ReverseMapSpec_Watermark: { target: targetB } });
    const highWater = world.maxTargetIndex;
    expect(highWater).toBe(entityIndex(targetB));

    // A lower target index never lowers the watermark
    spawn(storage, { ReverseMapSpec_Watermark: { target: targetA } });
    expect(world.maxTargetIndex).toBe(highWater);
  });

  describe("sole source storage", () => {
    const Rel = relation("ReverseMapSpec_Sole");
    const { ReverseMapSpec_Other } = components({ ReverseMapSpec_Other: { x: 0 } });

    /** Two storages able to source `Rel`, a live target, and a read of the sole source storage. */
    function createTwoSourceStorages() {
      const world = createWorld();
      const storageA = register(world, archetype([RelSpec_Comp], [Rel]));
      const storageB = register(world, archetype([ReverseMapSpec_Other], [Rel]));
      const target = spawn(register(world, archetype([RelSpec_Comp])));
      const readSole = () => {
        const meta = getRelationMeta(Rel);
        assert(meta != null);
        const relMap = world.reverseMap.get(meta);
        assert(relMap != null);
        return soleStorage(relMap);
      };
      return { storageA, storageB, target, readSole };
    }

    it("is the storage every source came from", () => {
      const { storageA, target, readSole } = createTwoSourceStorages();

      spawn(storageA, { ReverseMapSpec_Sole: { target } });
      spawn(storageA, { ReverseMapSpec_Sole: { target } });

      expect(readSole()).toBe(storageA);
    });

    it("is false once a second storage sources the relation", () => {
      const { storageA, storageB, target, readSole } = createTwoSourceStorages();
      spawn(storageA, { ReverseMapSpec_Sole: { target } });

      spawn(storageB, { ReverseMapSpec_Sole: { target } });

      expect(readSole()).toBe(false);
    });

    it("stays false when the sources of one storage are the only ones left", () => {
      const { storageA, storageB, target, readSole } = createTwoSourceStorages();
      const sourceB = spawn(storageB, { ReverseMapSpec_Sole: { target } });
      spawn(storageA, { ReverseMapSpec_Sole: { target } });
      despawn(storageB, sourceB);

      spawn(storageA, { ReverseMapSpec_Sole: { target } });

      expect(readSole()).toBe(false);
    });
  });

  it("reverseRemove deletes the entry but keeps the empty bucket", () => {
    const Rel = relation("ReverseMapSpec_Remove");
    const world = createWorld();
    const storage = register(world, archetype([RelSpec_Comp], [Rel]));
    const simpleStorage = register(world, archetype([RelSpec_Comp]));

    const meta = getRelationMeta(Rel);
    assert(meta != null);
    const targetId = spawn(simpleStorage);
    const sourceId = spawn(storage, { ReverseMapSpec_Remove: { target: targetId } });
    const targetIndex = entityIndex(targetId);

    reverseRemove(world.reverseMap, meta, targetIndex, entityIndex(sourceId));

    const reverseMap = world.reverseMap.get(meta);
    assert(reverseMap != null);
    const bucket = sourceBucket(reverseMap, targetIndex);

    expect(bucket?.size).toBe(0);
  });
});

describe("getTarget", () => {
  it("returns the target entity ID", () => {
    const Link = relation("GetTargetSpec_Link");
    const world = createWorld();
    const storage = register(world, archetype([RelSpec_Comp, Link]));
    const simpleStorage = register(world, archetype([RelSpec_Comp]));

    const targetId = spawn(simpleStorage);
    const entityId = spawn(storage, { GetTargetSpec_Link: { target: targetId } });

    expect(getTarget(world, entityId, Link)).toBe(targetId);
  });

  it("returns undefined for dead targets", () => {
    const Link = relation("GetTargetSpec_Dead");
    const world = createWorld();
    const storage = register(world, archetype([RelSpec_Comp], [Link]));
    const simpleStorage = register(world, archetype([RelSpec_Comp]));

    const targetId = spawn(simpleStorage);
    const entityId = spawn(storage, { GetTargetSpec_Dead: { target: targetId } });
    despawn(simpleStorage, targetId);

    expect(getTarget(world, entityId, Link)).toBeUndefined();
  });

  it("returns undefined for a stale source", () => {
    const Link = relation("GetTargetSpec_StaleSource");
    const world = createWorld();
    const storage = register(world, archetype([RelSpec_Comp], [Link]));
    const simpleStorage = register(world, archetype([RelSpec_Comp]));

    const targetId = spawn(simpleStorage);
    const entityId = spawn(storage, { GetTargetSpec_StaleSource: { target: targetId } });
    despawn(storage, entityId);
    // The new occupant of the slot is linked too, so a missing check would report its target.
    spawn(storage, { GetTargetSpec_StaleSource: { target: targetId } });

    expect(getTarget(world, entityId, Link)).toBeUndefined();
  });

  it("returns undefined for an unlinked optional relation", () => {
    const Link = relation("GetTargetSpec_Unlinked");
    const world = createWorld();
    const storage = register(world, archetype([RelSpec_Comp], [Link]));

    const entityId = spawn(storage);

    expect(getTarget(world, entityId, Link)).toBeUndefined();
  });

  it("errors when the relation is not on the entity's archetype", () => {
    const OnArch = relation("GetTargetSpec_OnArch");
    const NotOnArch = relation("GetTargetSpec_NotOnArch");
    const world = createWorld();
    register(world, archetype([RelSpec_Comp], [OnArch]));
    const simpleStorage = register(world, archetype([RelSpec_Comp]));

    const entityId = spawn(simpleStorage);

    expect(() => {
      getTarget(world, entityId, NotOnArch);
    }).toThrow(ERROR_RELATION_NOT_ON_ARCHETYPE);
  });
});

describe("getRelationMeta", () => {
  it("returns the relation descriptor for a relation", () => {
    const Owner = relation("RelSpec_MetaOwner", [RelSpec_Comp]);

    expect(getRelationMeta(Owner)).toBe(Owner);
  });

  it("returns undefined for a plain component", () => {
    expect(getRelationMeta(RelSpec_Comp)).toBeUndefined();
  });

  it.each([
    { label: "null", value: null },
    { label: "number", value: 42 },
    { label: "plain object", value: { isRelation: false } },
  ])("returns undefined for non-descriptor value ($label)", ({ value }) => {
    expect(getRelationMeta(value)).toBeUndefined();
  });
});
