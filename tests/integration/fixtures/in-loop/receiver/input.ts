// rewrite-applies: row-has
// oxlint-disable-next-line import/no-namespace -- a call through a namespace import is the form under test
import * as ecs from "ecstatic";

const Spot = ecs.component("ReceiverSpot", { x: 0 });
const Mark = ecs.component("ReceiverMark");

function absentApi(): typeof ecs | undefined {
  return undefined;
}

/**
 * Tests the current entity through a namespace import, an element read by a counted index, and an
 * absent receiver. Only the first is rewritten: the second counts once per row, and the third
 * throws at the first row.
 *
 * @returns How far the index counted, and what each test gave, in call order.
 */
export function scenario(): unknown {
  const storage = ecs.register(ecs.createWorld(), ecs.archetype([Spot], [Mark]));
  ecs.spawn(storage, { ReceiverSpot: { x: 1 }, ReceiverMark: true });
  ecs.spawn(storage, { ReceiverSpot: { x: 2 } });
  const apis = [ecs, ecs];
  const absent = absentApi();
  let trace = "";
  let n = 0;

  ecs.each(storage, (e) => {
    trace += `${ecs.has(storage, e.id, Mark)},`;
  });
  ecs.each(storage, (e) => {
    // oxlint-disable-next-line typescript/no-non-null-assertion -- a receiver with a side effect is the call form under test
    trace += `${apis[n++]!.has(storage, e.id, Mark)},`;
  });
  try {
    ecs.each(storage, (e) => {
      // oxlint-disable-next-line typescript/no-non-null-assertion -- an absent receiver asserted present is the call form under test
      trace += `${absent!.has(storage, e.id, Mark)},`;
    });
  } catch (error) {
    trace += error instanceof TypeError ? "threw" : "threw another error";
  }

  return { n, trace };
}
