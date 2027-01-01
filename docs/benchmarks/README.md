# Benchmark specifications

Index for the documentation of ecstatic's entity component system (ECS) benchmark suite. Each
specification file below covers one benchmark group, with one section per benchmark documenting its
setup, measured operation, and the code path it targets for regression detection.

The reference group is the exception. Each reference benchmark is a hand-inlined loop that sets a
speed ceiling for one iteration benchmark. Read each one against that iteration benchmark; it is not
a regression target.

For design rationale and omission justifications, see [rationale](rationale.md). Constants and the
component palette shared by every group are in [parameters](specifications/parameters.md).

Run the suite with `task bench` after `task build`, and the optimized suite with
`task bench-optimized`. Both compile the suites to JavaScript first. The `repset` package runs them,
each benchmark in a process of its own, on Node, Bun and Chromium. Flags after `--` go to repset:
`--runtime node` picks the runtimes, `--filter '^iteration/'` runs a subset, `--once` runs each
benchmark once untimed, and `-o report.json` writes the JSON report. Chromium needs its headless
shell installed first: `npx playwright-core@<version> install chromium-headless-shell`, with the
version `npm ls playwright-core` prints. [`benchmarks/README.md`](../../benchmarks/README.md) covers
running, the compiles, the runtimes, and the allocation gate.

## Benchmark groups

Benchmark ids are `<prefix><benchmark>`, so the prefix column doubles as the filter to run just that
group. repset reports each reading under its id and its runtime.

| Group        | Prefix          | Specification                                     | Source                                                                       |
| ------------ | --------------- | ------------------------------------------------- | ---------------------------------------------------------------------------- |
| Entity       | `entity/`       | [entity.md](specifications/entity.md)             | [`benchmarks/entity.bench.ts`](../../benchmarks/entity.bench.ts)             |
| Access       | `access/`       | [access.md](specifications/access.md)             | [`benchmarks/access.bench.ts`](../../benchmarks/access.bench.ts)             |
| Iteration    | `iteration/`    | [iteration.md](specifications/iteration.md)       | [`benchmarks/iteration.bench.ts`](../../benchmarks/iteration.bench.ts)       |
| Query        | `query/`        | [query.md](specifications/query.md)               | [`benchmarks/query.bench.ts`](../../benchmarks/query.bench.ts)               |
| Storage list | `storage-list/` | [storage-list.md](specifications/storage-list.md) | [`benchmarks/storage-list.bench.ts`](../../benchmarks/storage-list.bench.ts) |
| In-loop      | `in-loop/`      | [in-loop.md](specifications/in-loop.md)           | [`benchmarks/in-loop.bench.ts`](../../benchmarks/in-loop.bench.ts)           |
| Batch        | `many/`         | [batch.md](specifications/batch.md)               | [`benchmarks/many.bench.ts`](../../benchmarks/many.bench.ts)                 |
| Reference    | `reference/`    | [reference.md](specifications/reference.md)       | [`benchmarks/reference.bench.ts`](../../benchmarks/reference.bench.ts)       |
