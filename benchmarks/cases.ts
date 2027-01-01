/** Descriptions of repset benchmarks by what their body does to the world it runs over. */

import { destroyWorld, type World } from "ecstatic";
import type { Benchmark } from "repset";

/**
 * Release a benchmark context by destroying its world.
 *
 * @param ctx - The context to release; its world is unusable afterwards.
 */
function destroyCtxWorld(ctx: { world: World }): void {
  destroyWorld(ctx.world);
}

/**
 * Describe a benchmark whose body leaves its world as it found it: one build, then every warmup
 * and timed call over the same context.
 *
 * Benchmarks that must match, such as an `each()` benchmark and its inlined twin, pass the same
 * `build`, so they can differ only in the body they time.
 *
 * @param build - Builds the context the body runs over; repset calls it once per process, outside
 * the clock.
 * @param body - The pass to time; every call repset times receives the same context, so it must
 * leave that context as it found it.
 * @returns A repset benchmark with `build` as its shared setup and `body` as its function, whose
 * teardown destroys the context's world after the last timed call; nothing runs until it is
 * measured.
 */
export function warmedBench<C extends { world: World }>(
  build: () => C,
  body: (ctx: C) => void,
): Benchmark<C> {
  return { setup: build, fn: body, teardown: destroyCtxWorld };
}

/**
 * Describe a benchmark whose body uses up the world it runs against, so every timed call gets a
 * freshly built one. Most such bodies change the population, by spawning or despawning. A body can
 * also use up a world whose population it leaves alone, when it times work a world does only once
 * for the same input: `query/cache_cold` times a target's first resolution in a world, and a second
 * call that passed the same target object would find the cached one.
 *
 * @param build - Produces a fresh context; repset calls it before every timed call, outside the
 * clock.
 * @param body - Work to time, run exactly once on each context; it may consume the world freely.
 * @returns A repset benchmark that runs `build` before every call of `body`, whose teardown
 * destroys each context's world after its call; nothing runs until it is measured.
 */
export function manualBench<C extends { world: World }>(
  build: () => C,
  body: (ctx: C) => void,
): Benchmark<C> {
  return { setup: build, fn: body, teardown: destroyCtxWorld, setupPerCall: true };
}
