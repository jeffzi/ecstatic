/**
 * The generation every tracked entity id of a benchmark world sits at.
 *
 * The sources hold 1, so a world built from them, as the unit tests build it, has never-recycled
 * tracked slots. The benchmark compile emits this module with the generation `BENCH_GENERATION`
 * selects instead, so a compiled suite reads no environment variable while it builds a world.
 */
export const GENERATION: number = 1;
