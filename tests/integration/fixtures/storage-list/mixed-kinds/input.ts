// rewrite-applies: storage-list
// rewrite-applies: mode-realloc-safe
// rewrite-applies: read-boolean-field
// rewrite-applies: write-boolean-field
import { archetype, component, createWorld, each, register, spawn } from "ecstatic";
import { vi } from "vitest";

const Spot = component("PrismSpot", { x: 0 });
const Badge = component("PrismBadge");
const Gauge = component("PrismGauge", { full: false });

/** A row whose badge is a tag or holds data, and whose gauge is a boolean or a number, by storage. */
interface PrismView {
  readonly PrismSpot: { x: number };
  readonly PrismBadge?: unknown;
  readonly PrismGauge: { full: unknown };
}

/**
 * Lists a storage beside one whose components of the same names hold other fields: a tag there holds data, and a
 * boolean field there holds a number. One runtime refuses to define both, so the other storage comes from a second one.
 *
 * @returns What each row read, before and after it wrote its gauge.
 */
export async function scenario(): Promise<unknown> {
  const storage = register(createWorld(), archetype([Spot, Gauge], [Badge]));
  spawn(storage, { PrismSpot: { x: 3 }, PrismBadge: true });
  spawn(storage, { PrismSpot: { x: 4 }, PrismGauge: { full: true } });
  vi.resetModules();
  const { twins } = await import("./twin.js");
  const others = twins();
  let trace = "";

  for (const value of [true, false]) {
    each([storage, others, storage], (e: PrismView) => {
      trace += `${e.PrismSpot.x},${e.PrismBadge === undefined ? "none" : "badge"}`;
      trace += `,${String(e.PrismGauge.full)}`;
      e.PrismGauge.full = value;
      trace += `,${String(e.PrismGauge.full)};`;
    });
  }

  return trace;
}
