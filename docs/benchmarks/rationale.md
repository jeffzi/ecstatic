# Benchmark rationale

Why these benchmarks, and what each one reveals. For each benchmark's setup, measured operation, and
the code path it targets, see the [specification files](README.md#benchmark-groups); each file
states its teardown once in its intro.

---

## Overview

This is a **regression-detection benchmark suite** for ecstatic, an entity component system (ECS).
The `repset` package runs it on Node (V8), Bun (JavaScriptCore) and Chromium; `--runtime` picks
which. The goal is catching performance regressions between ecstatic releases, not comparing
ecstatic against other ECS frameworks.

Each benchmark targets a specific ecstatic code path. A regression rarely moves a single number (a
slowdown in `each()` moves every iteration benchmark), but the set that moves narrows where it
lives. A change confined to `deferred_despawn` and `many/despawn_half` points at the batch despawn
path; one that moves every `soa_*` benchmark points at the iteration view.

**Benchmarks are keyed to API forms and workload shapes, not to the current implementation.** The
suite doubles as the fixed contract for benchmark-driven optimization passes: during such a pass the
benchmark sources are off-limits, so a pass cannot make its numbers look good by editing what they
measure. A benchmark therefore earns its slot by covering a distinct API form or workload shape —
even when it currently executes nearly the same code as another. That overlap is an outcome the
suite enforces, not redundancy, and a future pass trading it away is exactly what it catches.

---

## Conventions

**World population model.** Entity, access, and batch benchmarks pre-populate the world at a 5x
multiplier: 4N background entities plus N tracked entities. The motivations:

- A realistic workload, where only ~20% of entities are actively operated on.
- Allocation pressure from the background population.
- Stable measurements reflecting production-like sparse-set density.
- Lookups that resolve against that density, rather than against a table small enough to sit
  entirely in cache — the access benchmarks measure the resolve chain, and a toy-sized world would
  hide most of its cost.

**Iteration, in-loop, query, and storage-list benchmarks use bare worlds.** Entity and batch
benchmarks need the populated world because structural operations behave differently under memory
pressure. Iteration benchmarks strip out the idle background population to isolate per-entity
throughput from world-size effects. Every entity in an iteration world belongs to a storage its
benchmark iterates. The frame benchmark iterates the background storage as one of its nine storages.
The in-loop benchmarks time an operation on the entity an `each()` pass is visiting, so their world
holds only the storage that pass iterates. The query benchmarks register only storages their query
visits, and the storage-list benchmarks only the storages they list.

**Warmup.** repset runs untimed warmup samples before it times any, so the measured body reflects
the engine's steady state rather than one-time optimization and inline-cache warmup costs. Warmup
also settles how many calls each timed sample spans. How long it runs depends on the benchmark's
lifecycle; each specification's Warmup row gives it.

**Sink pattern.** A module-level `sink` variable accumulates values from read-only benchmarks.
Writing the results to module state keeps them observable; without it, V8 may prove the loop body's
results unused and delete the work.

**Shuffle.** A Fisher-Yates shuffle on tracked entity arrays defeats insertion-order bias. Real
workloads access entities in unpredictable order; sequential access would give unrealistically
favorable cache behavior. The shuffle is driven by a seeded generator, so a given entity layout is
reproducible across runs.

**Timing lifecycle.** The `repset` package times the benchmark body and keeps its own code out of
the timed loop. Each benchmark is a `bench()` call in a suite file, built through the suite's
helpers in `benchmarks/helpers.ts`. Which helper depends on what the body does:

- **Net-neutral bodies** leave the population as they found it: reads, overwrites, or a
  despawn-then-respawn pair. `warmedBench` gives the world builder to repset as shared state. repset
  builds one world per process, outside the clock, and passes it to every call, warmup included.
  Each sample times its calls back to back and reports the sample's span divided by its count. The
  helper's teardown destroys the world after the last timed call.
- **World-consuming bodies** change the population. `manualBench` sets `setupPerCall`, so every call
  gets a fresh world: repset builds it before the call and destroys it after, both outside the
  clock. Each call starts from identical state.
- **Bodies that use up a world without changing its population** time work a world does only once
  for the same input. They take `manualBench` too, since a second call in the same world could skip
  that work. [`cache_cold`](specifications/query.md#cache_cold) is the only one: it times the first
  resolution of a query target in a world, and a second call that passed the same target object
  would find the cached one.

repset runs its own warmup; the suite adds none and forces no garbage collection. The suite passes
no body to an engine hook such as Bun's `noInline`. repset also times an empty body, and it fails a
benchmark whose body reads too close to the empty one, since such a body does too little work to
tell apart from the loop.

**Placement rule.** A change to how bodies are timed must not make placement matter. Identical code
timed in its home module and alone in a module of its own must not read further apart than
process-to-process variation allows. Judge it over ten processes per placement, running each home
process and its minimal counterpart back to back and testing the paired differences, on every
runtime the suite runs. Reject a change that adds such a placement effect unless it removes more
effects across the suite than it adds. A change may leave an existing effect in place. Record every
remaining effect in its benchmark's specification.

Batching a net-neutral body is sound only while the loop that repeats it times like a plain loop. If
the optimizing compiler works on the batching loop itself, a batched reading depends on how that
loop compiles around the body, not on the body alone.

Batching is what buys resolution. `performance.now()` advances in steps, and in Chromium a step is
about 5 µs. repset probes the step rather than assuming it. It then sizes every body's count of
calls per sample during warmup so a sample spans at least 200 steps, which keeps one step at most
0.5 % of the span. A body that already spans 200 steps runs once per sample. A world-consuming
body's count is sized during warmup only, so its timed samples can span fewer steps.

A batched reading is the median over samples of each sample's span divided by its count, and it need
not match the median of one call per sample. A change in count can therefore move a benchmark's
reading even when the body's cost is unchanged.
[`benchmarks/README.md`](../../benchmarks/README.md#running) shows how to fix the count across runs.

The timing run reports no heap statistic. For a world-consuming benchmark, the per-call world
construction would dominate the delta rather than reporting what the body itself allocated; the
[allocation gate](../../benchmarks/README.md#allocation-gate) measures memory instead.

**Process isolation.** Every benchmark is measured in a process of its own, so its figure carries no
residue from whatever ran before it and reading one benchmark against another is meaningful. The
suites run as compiled JavaScript, with no TypeScript loader in the process. Before it measures, the
process loads repset's own code and the benchmark's whole suite file, with its imports and every
other benchmark of that suite; it then times only the one benchmark. Code loaded in a process can
move a reading even when none of it runs; the specifications record each benchmark where that reads.
With every suite loaded in one file, `many/despawn` and `many/despawn_all` read no differently from
their suite file on Node, Bun or Chromium, over 10 alternating pairs of processes each (20 for
`many/despawn` on Bun). See [`benchmarks/README.md`](../../benchmarks/README.md) for how to run the
suite.

---

## Design decisions

**Entity-by-id get/set vs iteration-view access.** Inside `each()` callbacks, field access goes
through a view bound once per row, so a read or write costs a column lookup and an index — no entity
resolution. The field-count scaling benchmarks
([`soa_1field`][soa-1field]..[`soa_10field`][soa-10field]) cover the only variable there: how many
fields the callback touches per entity. The `get()`/`set()` functions are a different path: they
unpack an entity ID to its index, validate liveness under debug builds, and resolve the component
column with its error checks, on every call. The [access benchmarks](specifications/access.md) cover
this resolve-and-read/write path with scaling from 1 to 4 fields and both the field-descriptor and
component-record `set` overloads.

[soa-1field]: specifications/iteration.md#soa_1field
[soa-10field]: specifications/iteration.md#soa_10field

**Operations on the entity being visited get a group of their own.** The access benchmarks, and
entity benchmarks such as `despawn`, call an operation on an ID from a shuffled list, so finding the
entity's row is part of what they measure. A system often calls the same operations from inside an
`each()` callback, on `e.id`. There the pass already knows the row, and the operation finds it again
on every call. The [in-loop benchmarks](specifications/in-loop.md) price that call shape. The
build-time optimizer replaces most of these calls with a direct access by row; `despawn` and the
storage form of `get` keep their runtime call. Each operation comes in a storage form and a world
form because the two find the storage by different routes. The group runs in a bare world: the pass
and the operation touch one storage, and an idle background population would only add noise.

**Queries vary the number of storages and the form of the target.** A `query()` resolves its target
to the storages that match, enters each one, then runs the row loop that `each()` runs. The
iteration benchmarks already cover the row loop, so the [query benchmarks](specifications/query.md)
keep the body to one field read and the number of rows fixed, and vary what `query()` adds. The
number of storages, from 1 to 20, prices the work done per storage and a callback that meets a view
of another hidden class in each one. The form of the target decides whether the runtime resolves on
every call: it caches a resolution by the identity of the target object, so an array literal in the
call never finds one and a constant does. A literal over a local binding is a form of its own,
because it has to be built where the call stands. [`cache_cold`](specifications/query.md#cache_cold)
holds the first resolution in place whatever the form, and
[`helper_call`](specifications/query.md#helper_call) adds a call to the body, the workload that
keeps compiled code from holding a column in a local.

**A storage list is one call that does the work of several.** `each([a, b], …)` runs one callback
over the storages its caller names. It resolves no target, so the query group's resolution and
caching costs do not apply. Two costs are shared with a query: entering each storage, and a callback
that meets a view of a different hidden class in each. A filtered list also resolves its filter
against each storage. The [storage-list benchmarks](specifications/storage-list.md) vary the number
of storages, 2 and 4, and keep N fixed. A change between the two is therefore the cost of a storage,
not of more rows. The other way to write the pass is one `each()` call per storage, whose callbacks
each meet one kind of view. Every list benchmark therefore has a `_separate` counterpart written
that way, over the same world, with the same filter and a copy of the callback in each call. The
pair shows whether the shorter form costs anything, and a regression that moves only the list
benchmark lies in how `each()` handles a list.

**No add/remove component benchmarks.** ecstatic archetypes are static — component lists are fixed
at definition time. There are no archetype transitions and no runtime component mutation. This
eliminates an entire benchmark category that most ECS suites require.

**A clean world is not the world that ships.** Fresh, front-to-back storage is the easiest case and
the least representative one: real game worlds churn for hours, and swap-and-pop leaves the dense
array scrambled. [`post_churn_throughput`](specifications/iteration.md#post_churn_throughput)
therefore pairs with `throughput` on a deliberately fragmented world, so a regression in
swap-and-pop reorganization or freelist recycling has somewhere to show up. Inspired by the
`IteratePathological` benchmark in [EnTT](https://github.com/skypjack/entt), a C++ ECS library.

**Removing everything is a special case, so it cannot be the only one measured.** `many/despawn` and
`many/despawn_all` both clear the whole archetype, and the fill pass that back-fills freed slots is
skipped entirely when no entity survives. The pattern real games run is partial: projectile cleanup,
area-of-effect kills, wave teardown, deferred cleanup queues.
[`despawn_half`](specifications/batch.md#despawn_half) is the benchmark that actually reaches the
fill path, and its section prices the swaps and column copies involved.

**Both despawn-during-iteration idioms earn a slot.**
[`each_with_despawn`](specifications/iteration.md#each_with_despawn) despawns from inside the
iterating callback; [`deferred_despawn`](specifications/iteration.md#deferred_despawn) collects the
doomed IDs and flushes them afterwards. Real cleanup systems are written both ways and the two costs
diverge, so measuring only one would leave a regression in the other invisible. Each section covers
what its form pays for.

**The reference group is a ceiling, not a regression target.** Every other benchmark targets an
ecstatic code path; the timed bodies of the [reference benchmarks](specifications/reference.md) call
none. Each is a hand-inlined column loop, the shape a build-time optimizer would emit for one
`each()` call. It pairs with the iteration benchmark it mirrors and shares that benchmark's world
builder, warmup, and timing. The gap within a pair is what such an optimizer would buy for that call
site, measured on the same engine in the same suite run. A reference number says little about
ecstatic by itself: read each one against its iteration twin. The
[allocation gate](../../benchmarks/README.md#allocation-gate) measures ecstatic operations such as
`each()`, and a reference body calls none, so the gate has nothing to check there.

---

## Omissions

| Omitted                                             | Reason                                                                                                                                                                                                |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Component add/remove                                | Static archetypes — no runtime component mutation                                                                                                                                                     |
| Entity-count sweeps                                 | Every benchmark runs at `DEFAULT_N`; scaling curves belong to a profiling pass, not to regression detection. The query and storage-list groups vary the number of storages and keep N fixed           |
| Match-ratio variants                                | A filtered `each()` tests one flag per row, and a row that matches costs what an unfiltered one does, so the ratio only sets how many rows run the body                                               |
| Multi-component `each` scaling                      | Covered by the `soa_*` family, which varies field count on one component with no dispatch difference                                                                                                  |
| Filtered queries                                    | A target that needs a row test runs the matcher loop a filtered `each()` runs; the group prices what `query()` adds around either loop, resolving the target and entering the storages                |
| Storages a query does not match                     | A resolution leaves them out, so a cached one pays nothing for them; one that lacks a component of the target's `all` list is dropped at the first it lacks, before the work a matching storage takes |
| Storage lists longer than four                      | A caller writes the list out, so it stays short; a pass over many storages is a `query()`, and the query group covers up to 20                                                                        |
| A storage list with a filter and a call in the body | The filter decides which rows run and the call what the body may assume; `filtered` and `helper_call` price each on its own                                                                           |
| A filter that rules a listed storage out            | The call resolves the filter against that storage, finds that no row can match, and runs none, so the storage adds almost nothing to the pass                                                         |
