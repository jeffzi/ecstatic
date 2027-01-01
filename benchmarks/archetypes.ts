/**
 * Shared component and archetype definitions for the benchmark suite.
 *
 * Archetypes are module-scoped so every bench in a run reuses the same
 * descriptors: `archetype()` caches by component set, and a fresh descriptor
 * per bench would give each one a cold component-resolution path and make the
 * numbers incomparable.
 */

import { archetype, component, components, relation, resource } from "ecstatic";

// ---------------------------------------------------------------------------
// Shared component descriptors
// ---------------------------------------------------------------------------

export const { Aggro } = components({ Aggro: {} });
export const { Alive } = components({ Alive: {} });
export const { Armor } = components({ Armor: { def: 10 } });
export const { Health } = components({ Health: { hp: 100 } });
export const { Position } = components({ Position: { x: 0, y: 0 } });
export const { Velocity } = components({ Velocity: { dx: 0, dy: 0 } });

// ---------------------------------------------------------------------------
// Shared world-setup archetypes (used by the helpers.ts bench infrastructure)
// ---------------------------------------------------------------------------

export const trackedArch = archetype([Position, Velocity], [Alive]);
export const bgArch = archetype([Health, Armor], [Aggro]);

// ---------------------------------------------------------------------------
// entity / batch spawn archetypes
// ---------------------------------------------------------------------------

export const emptyArch = archetype([]);
export const spawnArch = archetype([Position], [Alive]);

// ---------------------------------------------------------------------------
// iteration archetypes
// ---------------------------------------------------------------------------

export const { A: CompA } = components({ A: { v: 0 } });
export const { B: CompB } = components({ B: { v: 0 } });
export const { C: CompC } = components({ C: { v: 0 } });
export const { D: CompD } = components({ D: { v: 0 } });
export const { E: CompE } = components({ E: { v: 0 } });

export const chainArch = archetype([CompA, CompB, CompC, CompD, CompE]);

export const { F1 } = components({ F1: { a: 0 } });
export const { F2 } = components({ F2: { a: 0, b: 0 } });
export const { F5 } = components({ F5: { a: 0, b: 0, c: 0, d: 0, e: 0 } });
export const { F10 } = components({
  F10: {
    a: 0,
    b: 0,
    c: 0,
    d: 0,
    e: 0,
    f: 0,
    g: 0,
    h: 0,
    i: 0,
    j: 0,
  },
});

export const soa1Arch = archetype([F1]);
export const soa2Arch = archetype([F2]);
export const soa5Arch = archetype([F5]);
export const soa10Arch = archetype([F10]);

// ---------------------------------------------------------------------------
// query archetypes
// ---------------------------------------------------------------------------

/**
 * Twenty archetypes a `Position` query matches, each `Position` plus a filler component of its own
 * (`Filler0` to `Filler19`), which the component set of no other archetype holds.
 */
export const queryArchetypes = Array.from({ length: 20 }, (_, k) =>
  archetype([Position, component(`Filler${String(k)}`, { v: 0 })]),
);

// ---------------------------------------------------------------------------
// storage-list archetypes
// ---------------------------------------------------------------------------

export const { Buff1 } = components({ Buff1: { val: 0 } });
export const { Buff2 } = components({ Buff2: { val: 0 } });
export const { Buff3 } = components({ Buff3: { val: 0 } });
export const { Buff4 } = components({ Buff4: { val: 0 } });

// Written out one by one: every element of a timed storage list needs a type that names its
// archetype, and the elements of a generated list share one type.
export const buff1Arch = archetype([Position, Buff1]);
export const buff2Arch = archetype([Position, Buff2]);
export const buff3Arch = archetype([Position, Buff3]);
export const buff4Arch = archetype([Position, Buff4]);

// ---------------------------------------------------------------------------
// allocation-gate resources and relations
// ---------------------------------------------------------------------------

/** Data-carrying optional used by the allocation gate's `enable_data`. */
export const { Shield } = components({ Shield: { hp: 0 } });
/** Position plus two optionals: `Alive` as a bare tag and `Shield` carrying data. */
export const tagArch = archetype([Position], [Alive, Shield]);

export const { Burning } = components({ Burning: {} });
/**
 * `tagArch` with one more optional tag. `Burning` sits before `Shield` because mask bits follow
 * declaration order: `Shield` must not have the same mask bit in both archetypes, or a filter on it
 * would resolve to the same mask in each.
 */
export const burningTagArch = archetype([Position], [Alive, Burning, Shield]);

/** The resource the allocation gate reads, sets and resets. */
export const Score = resource("Score", { value: 0, combo: 0 });

/** Pure link, optional on `linkArch` so a source can be linked and unlinked in place. */
export const Owner = relation("Owner");
/** Data-carrying link, required on `ownedArch` so spawn takes the target. */
export const Follows = relation("Follows", { offset: 0 });

/** Position with both relations optional, so `link`/`unlink` toggle in place. */
export const linkArch = archetype([Position], [Owner, Follows]);
/** Position with `Follows` required, so spawn must supply a target. */
export const ownedArch = archetype([Position, Follows]);
