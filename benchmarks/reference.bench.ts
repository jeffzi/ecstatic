/**
 * Reference ceilings: hand-inlined column loops, each the twin of an `each()` benchmark.
 *
 * Each benchmark here pairs with one in the iteration suite through the same
 * `warmedBench` helper — same world builder, same shared-world measurement — and
 * differs from it only in its timed body, the loop a
 * build-time optimizer would emit for that `each()` call. The gap between a
 * pair is what inlining that call site buys; these numbers are a ceiling to
 * compare against, not a regression target for the runtime.
 */

import { bench } from "repset";

import { warmedBench } from "./cases.js";
import { frameInlined, throughputInlined } from "./systems.js";
import { makeFrameWorld, makeThroughputWorld } from "./worlds.js";

// Twin of iteration/throughput.
bench(
  "reference/inlined_throughput",
  warmedBench(makeThroughputWorld, ({ trackedStorage }) => {
    throughputInlined(trackedStorage);
  }),
);

// Twin of iteration/frame.
bench("reference/inlined_frame", warmedBench(makeFrameWorld, frameInlined));
