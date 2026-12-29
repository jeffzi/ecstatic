import { entityIndex, MAX_GEN } from "../../src/ecstatic/entity-id.js";
import {
  archetype,
  components,
  createWorld,
  despawn,
  each,
  type EntityId,
  register,
  spawn,
  type Storage,
  type World,
} from "../../src/ecstatic/index.js";

/** Dense row of a live entity: sparse lookup by entity index. */
export function rowOf(storage: { sparse: Int32Array }, id: number): number {
  const row = storage.sparse[entityIndex(id)];
  if (row == null) throw new Error("entity index out of bounds");
  return row;
}

/** Values object whose `field` getter despawns `sibling` on read, then returns `value`. */
export function despawnOnRead(
  storage: Storage,
  sibling: EntityId,
  field: string,
  value: number,
): Record<string, number> {
  return {
    get [field](): number {
      despawn(storage, sibling);
      return value;
    },
  };
}

/**
 * Two rows of an empty `storage`, where despawning `victim` leaves its sparse slot
 * pointing at the bystander's row: a write that resolves the victim's row after a getter despawned
 * it lands on the bystander.
 *
 * @param world - World that has never spawned an entity.
 * @param storage - Storage of that world.
 * @returns The ids of the two rows.
 */
export function spawnVictim(
  world: World,
  storage: Storage,
): { bystander: EntityId; victim: EntityId } {
  // Takes slot 0: once free, slot 0 is what the victim's sparse entry names after its despawn.
  const slotZero = spawn(register(world, archetype([])));
  const bystander = spawn(storage);
  const victim = spawn(storage);
  despawn(world, slotZero);
  return { bystander, victim };
}

/** Number of distinct generations a slot hands out before its ids repeat. */
const SLOT_GENERATIONS = MAX_GEN - 1;

/**
 * Despawns and respawns the slot of `id` until the slot's live entity carries its last generation.
 * Freeing that entity makes `id` the slot's next id again.
 *
 * @param storage - Storage that owns `id`, with no other free slot in its world.
 * @param id - A live entity, the first its slot issued.
 * @returns The slot's live entity.
 */
export function spendGenerations(storage: Storage, id: EntityId): EntityId {
  let occupant = id;
  for (let i = 1; i < SLOT_GENERATIONS; i++) {
    despawn(storage, occupant);
    occupant = spawn(storage);
  }
  return occupant;
}

/** Tags read by the filter `Alpha ∧ (Beta ∨ Gamma) ∧ ¬Delta`, and one, `Extra`, outside it. */
export const {
  ParityAlpha: Alpha,
  ParityBeta: Beta,
  ParityGamma: Gamma,
  ParityDelta: Delta,
  ParityExtra: Extra,
} = components({
  ParityAlpha: {},
  ParityBeta: {},
  ParityGamma: {},
  ParityDelta: {},
  ParityExtra: {},
});

const ParityArch = archetype([], [Alpha, Beta, Gamma, Delta, Extra]);

/**
 * Storage of the parity tags, with its filter's visits.
 *
 * @returns The storage, and `matchedIds`, which gives the ids the filter visits in order. Its first
 *   call registers the filter's matcher.
 */
export function createParityStorage(): {
  storage: Storage<typeof ParityArch>;
  matchedIds: () => number[];
} {
  const storage = register(createWorld(), ParityArch);
  const matchedIds = (): number[] => {
    const visited: number[] = [];
    each(storage, { all: [Alpha], any: [Beta, Gamma], none: [Delta] }, (e) => {
      visited.push(e.id);
    });
    return visited;
  };
  return { storage, matchedIds };
}

/**
 * Mutable view over a `ComponentDescriptor`'s internal fields, for tests that
 * need to poke at descriptor internals (e.g. renaming a component to a
 * reserved name) without a raw `as unknown as Record<string, unknown>` cast.
 */
export interface DescriptorView {
  __ecstatic_name: string;
  __ecstatic_fields: string[];
  __ecstatic_defaults: Record<string, unknown>;
  __ecstatic_default_values: unknown[];
  __ecstatic_is_reference: (boolean | undefined)[];
  __ecstatic_component_key: string;
  __ecstatic_column_ctor?: (
    | typeof Float64Array
    | typeof Float32Array
    | typeof Int32Array
    | typeof Int16Array
    | typeof Int8Array
    | typeof Uint32Array
    | typeof Uint16Array
    | typeof Uint8Array
    | undefined
  )[];
}

/** Type guard narrowing an unknown value to {@link DescriptorView}. */
export function isDescriptorView(v: unknown): v is DescriptorView {
  return (
    v !== null &&
    typeof v === "object" &&
    "__ecstatic_name" in v &&
    "__ecstatic_fields" in v &&
    "__ecstatic_defaults" in v
  );
}

/**
 * Narrows a component descriptor to a mutable {@link DescriptorView}, for tests
 * that mutate descriptor internals (e.g. `__ecstatic_name`) to exercise edge
 * cases the public API can't reach.
 *
 * @param c - Value expected to be a component descriptor.
 * @returns The same object, typed as a mutable {@link DescriptorView}.
 * @throws Error when `c` is not a descriptor.
 */
export const asMutableDescriptor = (c: unknown): DescriptorView => {
  if (isDescriptorView(c)) return c;
  throw new Error(`Expected DescriptorView, got ${typeof c}`);
};
