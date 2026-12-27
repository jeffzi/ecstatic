// oxlint-disable-next-line import/no-namespace -- a call through a namespace import is the form under test
import * as ecs from "ecstatic";

import { Mover } from "../../schema.js";

function absentApi(): typeof ecs | undefined {
  return undefined;
}

/**
 * Calls each through a call result, an absent optional receiver, and a namespace import. Only the
 * last is compiled into a loop: the first loads its receiver once, and the second visits no row.
 *
 * @returns How often the receiver was loaded, and what each call saw, in call order.
 */
export function scenario(): unknown {
  const movers = ecs.register(ecs.createWorld(), Mover);
  ecs.spawn(movers, { Position: { x: 1, y: 0 } });
  ecs.spawn(movers, { Position: { x: 2, y: 0 } });
  const trace: unknown[] = [];
  let loads = 0;
  const loadApi = (): typeof ecs => {
    loads += 1;
    return ecs;
  };
  const absent = absentApi();

  loadApi().each(movers, (e) => {
    trace.push(["loaded", e.Position.x]);
  });
  absent?.each(movers, (e) => {
    trace.push(["absent", e.Position.x]);
  });
  ecs.each(movers, (e) => {
    trace.push(["namespace", e.Position.x]);
  });

  return { loads, trace };
}
