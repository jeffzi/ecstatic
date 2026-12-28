import { MAX_INDEX } from "../src/ecstatic/entity-id.js";

/** Generation counter packed in an entity id; an id's first generation is 1. */
export function entityGen(id: number): number {
  return Math.floor(id / MAX_INDEX);
}
