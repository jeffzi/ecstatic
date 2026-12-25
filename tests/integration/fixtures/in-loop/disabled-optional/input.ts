// rewrite-applies: row-get-optional
// rewrite-applies: row-set-optional
// rewrite-applies: row-set-record
import {
  archetype,
  component,
  createWorld,
  disable,
  each,
  enable,
  get,
  register,
  set,
  spawn,
  type Storage,
} from "ecstatic";

const Spot = component("DozeSpot", { x: 0 });
const Lamp = component("DozeLamp", { watts: 0, on: false });
const Doze = archetype([Spot], [Lamp]);

/** A storage of one row whose lamp is disabled, its slot holding 40 watts. */
function dozing(): Storage<typeof Doze> {
  const storage = register(createWorld(), Doze);
  const id = spawn(storage, { DozeSpot: { x: 1 }, DozeLamp: { watts: 40, on: true } });
  disable(storage, id, Lamp);
  return storage;
}

/** What `run` leaves in the lamp slot of a fresh storage, with the message it threw. */
function outcome(run: (storage: Storage<typeof Doze>) => void): unknown {
  const storage = dozing();
  let error: string | undefined;
  try {
    run(storage);
  } catch (caught) {
    error = caught instanceof Error ? caught.message : "thrown";
  }
  const slots: unknown[] = [];
  each(storage, (e) => {
    enable(storage, e.id, Lamp);
    slots.push(get(storage, e.id, Lamp.watts), get(storage, e.id, Lamp.on));
  });
  return { error, slots };
}

/**
 * Reads and writes a disabled component: the call throws with checks on and reaches the stored slot without them. A
 * value that disables the component runs before the check, and an empty record has nothing to check.
 *
 * @returns What each loop read, threw, and left in the slot.
 */
export function scenario(): unknown {
  let read = "";
  return {
    get: outcome((given) => {
      const storage = given;
      each(storage, (e) => {
        read += `${get(storage, e.id, Lamp.watts)},${get(storage, e.id, Lamp.on)};`;
      });
    }),
    set: outcome((given) => {
      const storage = given;
      each(storage, (e) => {
        set(storage, e.id, Lamp.watts, 60);
      });
    }),
    record: outcome((given) => {
      const storage = given;
      each(storage, (e) => {
        set(storage, e.id, Lamp, { on: false, watts: 25 });
      });
    }),
    empty: outcome((given) => {
      const storage = given;
      each(storage, (e) => {
        set(storage, e.id, Lamp, {});
      });
    }),
    disabling: outcome((given) => {
      const storage = given;
      each(storage, (e) => {
        enable(storage, e.id, Lamp);
        set(storage, e.id, Lamp.watts, (disable(storage, e.id, Lamp), 75));
      });
    }),
    read,
  };
}
