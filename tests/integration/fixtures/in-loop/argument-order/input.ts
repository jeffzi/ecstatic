// rewrite-applies: row-has-array
// rewrite-applies: row-enable-values
// rewrite-applies: row-get-required
// rewrite-applies: row-get-optional
// rewrite-applies: row-set-optional
// rewrite-applies: row-set-record
// rewrite-applies: row-world-form
import {
  archetype,
  component,
  createWorld,
  each,
  enable,
  get,
  has,
  register,
  set,
  spawn,
} from "ecstatic";

const Spot = component("RankSpot", { x: 0, y: 0 });
const Badge = component("RankBadge", { stars: 0, shiny: false });
const Sash = component("RankSash");

/**
 * Records each evaluation of the world, component, and value arguments, which run once each in the order written.
 *
 * @returns The evaluations, what the reads gave, and the fields the calls left.
 */
export function scenario(): unknown {
  const world = createWorld();
  const storage = register(world, archetype([Spot], [Badge, Sash]));
  const id = spawn(storage, { RankSpot: { x: 1, y: 2 } });
  let order = "";
  let given = "";

  each(storage, (e) => {
    enable(((order += "w"), world), e.id, ((order += "c"), Badge), ((order += "v;"), { stars: 4 }));
    given += `${has(((order += "w"), world), e.id, [((order += "a"), Badge), ((order += "b;"), Sash)])},`;
    given += `${get(((order += "w"), world), e.id, ((order += "c;"), Badge).stars)};`;
    set(((order += "w"), world), e.id, ((order += "c"), Badge).shiny, ((order += "v;"), true));
    set(((order += "w"), world), e.id, ((order += "c"), Spot), {
      y: ((order += "y"), get(storage, e.id, Spot.x)),
      x: ((order += "x;"), get(storage, e.id, Spot.y)),
    });
  });

  return {
    order,
    given,
    fields: [
      get(storage, id, Spot.x),
      get(storage, id, Spot.y),
      get(storage, id, Badge.stars),
      get(storage, id, Badge.shiny),
    ],
  };
}
