import { assert, describe, expect, it } from "vitest";

import { ERROR_RELATION_NOT_ON_ARCHETYPE } from "../../src/ecstatic/entity/relation-columns.js";
import { ERROR_STALE_ENTITY_ID } from "../../src/ecstatic/entity/resolve.js";
import {
  archetype,
  components,
  createWorld,
  despawn,
  each,
  get,
  getSources,
  getTarget,
  link,
  ref,
  register,
  relation,
  spawn,
  spawnMany,
  unlink,
} from "../../src/ecstatic/index.js";
import { getRelationMeta } from "../../src/ecstatic/relation.js";
import { despawnOnRead, rowOf, spawnVictim, spendGenerations } from "./fixtures.js";

const { LinkSpec_Comp } = components({ LinkSpec_Comp: { x: 0, y: 0 } });

describe("link and unlink", () => {
  it("link creates the reverse entry and getTarget resolves it", () => {
    const Rel = relation("LinkSpec_Optional");
    const world = createWorld();
    const storage = register(world, archetype([LinkSpec_Comp], [Rel]));

    const targetId = spawn(storage);
    const sourceId = spawn(storage);

    link(world, sourceId, Rel, targetId);

    expect(getTarget(world, sourceId, Rel)).toBe(targetId);
    expect(getSources(world, Rel, targetId)).toStrictEqual([sourceId]);
  });

  it("link retargets: removes the previous target's entry and adds the new one", () => {
    const Rel = relation("LinkSpec_Retarget");
    const world = createWorld();
    const storage = register(world, archetype([LinkSpec_Comp], [Rel]));

    const targetA = spawn(storage);
    const targetB = spawn(storage);
    const sourceId = spawn(storage);
    link(world, sourceId, Rel, targetA);

    link(world, sourceId, Rel, targetB);

    expect(getTarget(world, sourceId, Rel)).toBe(targetB);
    expect(getSources(world, Rel, targetA)).toStrictEqual([]);
    expect(getSources(world, Rel, targetB)).toStrictEqual([sourceId]);
  });

  it("link writes data fields on a required relation", () => {
    const DataRel = relation("LinkSpec_RequiredData", [], { weight: 0 });
    const world = createWorld();
    const storage = register(world, archetype([LinkSpec_Comp, DataRel]));
    const simpleStorage = register(world, archetype([LinkSpec_Comp]));

    const targetA = spawn(simpleStorage);
    const targetB = spawn(simpleStorage);
    const sourceId = spawn(storage, { LinkSpec_RequiredData: { target: targetA } });

    link(world, sourceId, DataRel, targetB, { weight: 7 });

    expect(getTarget(world, sourceId, DataRel)).toBe(targetB);
    expect(get(storage, sourceId, DataRel.weight)).toBe(7);
    expect(getSources(world, DataRel, targetA)).toStrictEqual([]);
    expect(getSources(world, DataRel, targetB)).toStrictEqual([sourceId]);
  });

  it("link errors on a stale source ID #checked", () => {
    const Rel = relation("LinkSpec_StaleSource");
    const world = createWorld();
    const storage = register(world, archetype([LinkSpec_Comp], [Rel]));

    const targetId = spawn(storage);
    const sourceId = spawn(storage);
    despawn(storage, sourceId);

    expect(() => {
      link(world, sourceId, Rel, targetId);
    }).toThrow(ERROR_STALE_ENTITY_ID);
  });

  it("link errors on a stale target #checked", () => {
    const Rel = relation("LinkSpec_StaleTarget");
    const world = createWorld();
    const storage = register(world, archetype([LinkSpec_Comp], [Rel]));

    const targetId = spawn(storage);
    const sourceId = spawn(storage);
    despawn(storage, targetId);

    expect(() => {
      link(world, sourceId, Rel, targetId);
    }).toThrow("LinkSpec_StaleTarget");
  });

  it("unlink clears the target column, presence bit, and reverse entry", () => {
    const Rel = relation("UnlinkSpec_Clear");
    const world = createWorld();
    const storage = register(world, archetype([LinkSpec_Comp], [Rel]));

    const targetId = spawn(storage);
    const sourceId = spawn(storage);
    link(world, sourceId, Rel, targetId);

    unlink(world, sourceId, Rel);

    expect(getTarget(world, sourceId, Rel)).toBeUndefined();
    expect(getSources(world, Rel, targetId)).toStrictEqual([]);
    const linked: number[] = [];
    each(storage, { all: [Rel] }, (e) => {
      linked.push(e.id);
    });
    expect(linked).toStrictEqual([]);
    const relMeta = getRelationMeta(Rel);
    assert(relMeta != null);
    // No public read tells a cleared target from one left behind.
    expect(storage.columns.get(relMeta)?.["target"]?.[rowOf(storage, sourceId)]).toBe(0);
  });

  it("unlink on an already-unlinked optional relation is a no-op", () => {
    const Rel = relation("UnlinkSpec_NoOp");
    const world = createWorld();
    const storage = register(world, archetype([LinkSpec_Comp], [Rel]));

    const sourceId = spawn(storage);

    unlink(world, sourceId, Rel);

    expect(getTarget(world, sourceId, Rel)).toBeUndefined();
  });

  it("unlink errors on a required relation", () => {
    const Rel = relation("UnlinkSpec_Required");
    const world = createWorld();
    const storage = register(world, archetype([LinkSpec_Comp, Rel]));
    const simpleStorage = register(world, archetype([LinkSpec_Comp]));

    const targetId = spawn(simpleStorage);
    const sourceId = spawn(storage, { UnlinkSpec_Required: { target: targetId } });

    expect(() => {
      unlink(world, sourceId, Rel);
    }).toThrow("UnlinkSpec_Required");
  });
});

describe("link/unlink archetype guard", () => {
  it("link errors when relation not on archetype", () => {
    const OnArch = relation("ArchGuard_OnArch");
    const NotOnArch = relation("ArchGuard_NotOnArch");
    const world = createWorld();
    const simpleStorage = register(world, archetype([LinkSpec_Comp]));
    const storage = register(world, archetype([LinkSpec_Comp, OnArch]));

    const targetId = spawn(simpleStorage);
    const entityId = spawn(storage, { ArchGuard_OnArch: { target: targetId } });

    expect(() => {
      link(world, entityId, NotOnArch, targetId);
    }).toThrow(ERROR_RELATION_NOT_ON_ARCHETYPE);
  });

  it("unlink errors when relation not on archetype", () => {
    const OnArch = relation("ArchGuard_OnArch2");
    const NotOnArch = relation("ArchGuard_NotOnArch2");
    const world = createWorld();
    const simpleStorage = register(world, archetype([LinkSpec_Comp]));
    const storage = register(world, archetype([LinkSpec_Comp, OnArch]));

    const targetId = spawn(simpleStorage);
    const entityId = spawn(storage, { ArchGuard_OnArch2: { target: targetId } });

    expect(() => {
      unlink(world, entityId, NotOnArch);
    }).toThrow(ERROR_RELATION_NOT_ON_ARCHETYPE);
  });
});

describe("filtered each reflects link/unlink mutations", () => {
  it("filtered each reflects a newly linked optional relation", () => {
    const Rel = relation("LinkMatcherCache_Rel");
    const world = createWorld();
    const storage = register(world, archetype([LinkSpec_Comp], [Rel]));

    const targetId = spawn(storage);
    const sourceId = spawn(storage);

    let matchedCountBefore = 0;
    each(storage, { all: [Rel] }, () => {
      matchedCountBefore += 1;
    });

    expect(matchedCountBefore).toBe(0);

    link(world, sourceId, Rel, targetId);

    let matchedCountAfter = 0;
    each(storage, { all: [Rel] }, (e) => {
      matchedCountAfter += 1;
      expect(e.id).toBe(sourceId);
    });
    expect(matchedCountAfter).toBe(1);
  });

  it("filtered each excludes unlinked optional relation", () => {
    const Rel = relation("UnlinkMatcherCache_Rel");
    const world = createWorld();
    const storage = register(world, archetype([LinkSpec_Comp], [Rel]));

    // Establish the relation with link() before any matcher exists — with no
    // matchers yet, link()'s own refresh is a no-op, so this isolates unlink().
    const targetId = spawn(storage);
    const sourceId = spawn(storage);
    link(world, sourceId, Rel, targetId);

    let matchedCountBefore = 0;
    each(storage, { all: [Rel] }, (e) => {
      matchedCountBefore += 1;
      expect(e.id).toBe(sourceId);
    });
    expect(matchedCountBefore).toBe(1);

    unlink(world, sourceId, Rel);

    let matchedCountAfter = 0;
    each(storage, { all: [Rel] }, () => {
      matchedCountAfter += 1;
    });
    expect(matchedCountAfter).toBe(0);
  });
});

describe("link value storage", () => {
  it("link stores object values by reference", () => {
    const LinkRefTest = relation("LinkRefTest", [], {
      config: ref<{ enabled: boolean; timeout: number }>(),
    });
    const world = createWorld();
    const storage = register(world, archetype([LinkSpec_Comp, LinkRefTest]));
    const simpleStorage = register(world, archetype([LinkSpec_Comp]));

    const targetId = spawn(simpleStorage);
    const sourceId = spawn(storage, { LinkRefTest: { target: targetId } });

    const configObj = { enabled: true, timeout: 1000 };
    link(world, sourceId, LinkRefTest, targetId, { config: configObj });

    const storedConfig = get(storage, sourceId, LinkRefTest.config);

    expect(storedConfig).toBe(configObj);
  });
});

describe("link values reads", () => {
  /** Builds a storage with an optional relation `name`, two targets beside an unlinked source in it. */
  function createOptionalLink(name: string) {
    const Rel = relation(name, [], { weight: 0, kind: 0 });
    const world = createWorld();
    const storage = register(world, archetype([LinkSpec_Comp], [Rel]));
    const firstTarget = spawn(storage);
    const secondTarget = spawn(storage);
    const sourceId = spawn(storage);
    return { Rel, world, storage, firstTarget, secondTarget, sourceId };
  }

  it("optional relation writes a getter value that grows the storage, reading it once", () => {
    const { Rel, world, storage, firstTarget, sourceId } = createOptionalLink("LinkReadOpt_Rel");
    let reads = 0;
    const values = {
      get weight(): number {
        reads += 1;
        spawnMany(storage, 16);
        return 3;
      },
    };

    link(world, sourceId, Rel, firstTarget, values);

    expect(get(storage, sourceId, Rel.weight)).toBe(3);
    expect(getTarget(world, sourceId, Rel)).toBe(firstTarget);
    expect(getSources(world, Rel, firstTarget)).toStrictEqual([sourceId]);
    expect(reads).toBe(1);
  });

  it("optional relation writes a getter value that despawns an earlier sibling to the moved row", () => {
    const { Rel, world, storage, firstTarget, secondTarget, sourceId } =
      createOptionalLink("LinkDespawnOpt_Rel");
    const values = despawnOnRead(storage, secondTarget, "weight", 3);

    link(world, sourceId, Rel, firstTarget, values);

    expect(get(storage, sourceId, Rel.weight)).toBe(3);
    expect(getTarget(world, sourceId, Rel)).toBe(firstTarget);
  });

  it("throws and keeps the old target when a getter despawns the new one #checked", () => {
    const Rel = relation("LinkDespawnTarget_Rel", [], { weight: 0 });
    const world = createWorld();
    const storage = register(world, archetype([LinkSpec_Comp], [Rel]));
    const targets = register(world, archetype([LinkSpec_Comp]));
    const oldTarget = spawn(targets);
    const newTarget = spawn(targets);
    const source = spawn(storage);
    link(world, source, Rel, oldTarget);
    const values = despawnOnRead(targets, newTarget, "weight", 3);

    expect(() => {
      link(world, source, Rel, newTarget, values);
    }).toThrow("LinkDespawnTarget_Rel");
    expect(getTarget(world, source, Rel)).toBe(oldTarget);
  });

  it("throws and leaves the other rows alone when a getter despawns the source #checked", () => {
    const Rel = relation("LinkDespawnSource_Rel", [], { weight: 0 });
    const world = createWorld();
    const storage = register(world, archetype([LinkSpec_Comp], [Rel]));
    const { bystander, victim } = spawnVictim(world, storage);
    link(world, bystander, Rel, bystander, { weight: 7 });
    const values = despawnOnRead(storage, victim, "weight", 3);

    expect(() => {
      link(world, victim, Rel, bystander, values);
    }).toThrow(ERROR_STALE_ENTITY_ID);
    expect(get(storage, bystander, Rel.weight)).toBe(7);
    expect(getSources(world, Rel, bystander)).toStrictEqual([bystander]);
  });

  it("keeps the current value of an absent or undefined field", () => {
    const { Rel, world, storage, firstTarget, secondTarget, sourceId } =
      createOptionalLink("LinkKeepOpt_Rel");
    link(world, sourceId, Rel, firstTarget, { weight: 3, kind: 4 });

    // @ts-expect-error the types reject an explicit undefined; JavaScript callers can still pass one
    link(world, sourceId, Rel, secondTarget, { weight: undefined });

    expect(get(storage, sourceId, Rel.weight)).toBe(3);
    expect(get(storage, sourceId, Rel.kind)).toBe(4);
  });
});

describe("link to the target the source already has", () => {
  it.each([
    { path: "optional relation", required: false },
    { path: "required relation", required: true },
  ])("$path keeps the source's place in getSources order", ({ path, required }) => {
    const name = `LinkSameTarget ${path}`;
    const Rel = relation(name);
    const world = createWorld();
    const targets = register(world, archetype([LinkSpec_Comp]));
    const sources = register(
      world,
      required ? archetype([LinkSpec_Comp, Rel]) : archetype([LinkSpec_Comp], [Rel]),
    );
    const target = spawn(targets);
    const first = spawn(sources, { [name]: { target } });
    const second = spawn(sources, { [name]: { target } });

    link(world, first, Rel, target);

    expect(getSources(world, Rel, target)).toStrictEqual([first, second]);
  });

  it("registers the source when the stored id was recycled by a new target", () => {
    const Rel = relation("LinkRecycled_Rel");
    const world = createWorld();
    const targets = register(world, archetype([LinkSpec_Comp]));
    const sources = register(world, archetype([LinkSpec_Comp, Rel]));
    const deadTarget = spawn(targets);
    const source = spawn(sources, { LinkRecycled_Rel: { target: deadTarget } });
    despawn(targets, spendGenerations(targets, deadTarget));
    const recycled = spawn(targets);

    expect(recycled).toBe(deadTarget);
    expect(getSources(world, Rel, recycled)).toStrictEqual([]);

    link(world, source, Rel, recycled);

    expect(getSources(world, Rel, recycled)).toStrictEqual([source]);
  });
});
