// rewrite-applies: mode-hoisted
// rewrite-applies: query-target-hoisted
// rewrite-applies: component-guard
// rewrite-applies: storage-presence
import { archetype, component, createWorld, get, query, register, spawn } from "ecstatic";

const Spot = component("ReefSpot", { x: 0, order: 0 });
const Glow = component("ReefGlow", { power: 0 });

/** The target of the pass whose target is no literal, so its call stays. */
const GLOWING = { all: [Spot, Glow] } as const;

/**
 * Runs a pass per target form, a literal over module-level components, a literal over a local one,
 * and a binding, in hazard-free bodies: the first compiles hoisted, and the others keep their
 * runtime call. Glow is required in one storage, so its loop tests no row, and optional in another,
 * whose loop skips the rows that lack it.
 *
 * @returns Each lit row's visit record and power, and the dark row's visit record, after every pass.
 */
export function scenario(): unknown {
  const world = createWorld();
  const always = register(world, archetype([Spot, Glow]));
  const sometimes = register(world, archetype([Spot], [Glow]));
  const lit = [
    spawn(always, { ReefSpot: { x: 1 }, ReefGlow: { power: 2 } }),
    spawn(always, { ReefSpot: { x: 2 }, ReefGlow: { power: 4 } }),
    spawn(sometimes, { ReefSpot: { x: 3 }, ReefGlow: { power: 6 } }),
  ];
  const dark = spawn(sometimes, { ReefSpot: { x: 4 } });
  let step = 0;

  query(world, [Spot, Glow], (e) => {
    step += 1;
    e.ReefSpot.order = e.ReefSpot.order * 10 + step;
    e.ReefGlow.power += e.ReefSpot.x;
  });

  const local = Glow;
  query(world, { all: [Spot, local] }, (e) => {
    step += 1;
    e.ReefSpot.order = e.ReefSpot.order * 10 + step;
    e.ReefGlow.power *= 2;
  });

  query(world, GLOWING, (e) => {
    step += 1;
    e.ReefSpot.order = e.ReefSpot.order * 10 + step;
    e.ReefGlow.power -= 1;
  });

  return {
    lit: lit.map((id) => [get(world, id, Spot.order), get(world, id, Glow.power)]),
    dark: get(world, dark, Spot.order),
  };
}
