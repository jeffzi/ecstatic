import {
  archetype,
  component,
  createWorld,
  each,
  type EachFilter,
  query,
  register,
  spawn,
} from "ecstatic";

const Spot = component("BannerSpot", { x: 0 });
const Flag = component("BannerFlag", { hue: 0 });

/**
 * Tags a template on every row of a query and of an each whose filter is resolved at runtime. The
 * query runs over a storage that requires `Flag` and one that holds it as optional; the each runs
 * over the second, under a filter every row satisfies and one only some rows satisfy.
 *
 * @returns For each call site, the text its rows gave in visit order, and how many strings objects
 *   its template passed: one, as a tagged template has one strings object per place in the source.
 */
export function scenario(): unknown {
  const world = createWorld();
  const required = register(world, archetype([Spot, Flag]));
  const optional = register(world, archetype([Spot], [Flag]));
  spawn(required, { BannerSpot: { x: 1 }, BannerFlag: { hue: 10 } });
  spawn(required, { BannerSpot: { x: 2 }, BannerFlag: { hue: 20 } });
  spawn(optional, { BannerSpot: { x: 3 }, BannerFlag: { hue: 30 } });
  spawn(optional, { BannerSpot: { x: 4 } });
  spawn(optional, { BannerSpot: { x: 5 }, BannerFlag: { hue: 50 } });
  const passed = new Set<TemplateStringsArray>();
  const label = (strings: TemplateStringsArray, ...values: number[]): string => {
    passed.add(strings);
    return String.raw(strings, ...values);
  };

  const queried: string[] = [];
  // expect-diagnostic: 99922 CALLBACK_TAGGED_TEMPLATE 3
  query(world, [Flag], (e) => {
    queried.push(label`hue ${e.BannerFlag.hue}`);
  });
  const queryStrings = passed.size;

  passed.clear();
  const every: EachFilter = { all: [Spot] };
  const flagged: EachFilter = { all: [Flag] };
  const iterated: string[] = [];
  for (const filter of [every, flagged]) {
    // expect-diagnostic: 99922 CALLBACK_TAGGED_TEMPLATE 5
    each(optional, filter, (e) => {
      iterated.push(label`x ${e.BannerSpot.x}`);
    });
  }

  return { queried, queryStrings, iterated, eachStrings: passed.size };
}
