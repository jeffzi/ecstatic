# Query benchmarks

Source: [`benchmarks/query.bench.ts`](../../../benchmarks/query.bench.ts)

Shared constants (`N`) are defined in [parameters](parameters.md); the `sink` accumulator is
explained in [rationale](../rationale.md#conventions).

Each benchmark is one `query()` pass that adds up `Position.x`. The group varies two things: how
many storages the pass crosses, and how the call names its target. The target is the component list
or filter object that `query()` takes after the world. It comes in three forms:

- An **inline** target is an array literal in the call, over module-level components.
- A **constant** target (`_const`) is an array the module builds once.
- A **local** target (`_local`) is an array literal in the call that names a component bound inside
  the function.

Unless they say otherwise, the rationales below describe the plain suite, where every call is a
runtime `query()`. In the optimized suite, the calls with an inline target are compiled to loops
that resolve the target once per world and read columns without a view. The constant and local forms
stay runtime calls there, so a gap between an inline benchmark and its `_const` or `_local` twin
compares compiled code with the runtime.

Every query benchmark runs against a bare world. Its only storages are the ones the query visits,
each `Position` plus a filler component of its own, and they share N entities evenly. Every pass
therefore visits N rows, however many storages it crosses.

`cache_cold` times the first resolution of a target in a world, which happens once per world. The
suite's `manualBench` helper gives it a fresh world for every call: repset builds it before the call
and destroys it after, both outside the clock. The rest are
[net-neutral](../rationale.md#conventions) and reuse one world, built once per process, timing their
calls back to back. Warmup sizes each sample to span at least 200 timer steps; the timed samples of
`cache_cold` can span fewer ([timing lifecycle](../rationale.md#conventions)). Every benchmark here
ends with `destroyWorld()`.

- [cache_cold](#cache_cold)
- [across_1arch](#across_1arch)
- [across_5arch](#across_5arch)
- [across_10arch](#across_10arch)
- [across_20arch](#across_20arch)
- [across_1arch_const](#across_1arch_const)
- [across_5arch_const](#across_5arch_const)
- [across_10arch_const](#across_10arch_const)
- [across_20arch_const](#across_20arch_const)
- [across_1arch_local](#across_1arch_local)
- [across_20arch_local](#across_20arch_local)
- [helper_call](#helper_call)

## cache_cold

**Purpose:** Measure a `query()` whose target was never resolved in this world.

| Property | Value                                                                                                                                      |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Setup    | Bare world, N entities split evenly across 20 storages (50 each), then one empty `query()` pass                                            |
| Warmup   | Fresh world per call; until 1000 samples or 3000 ms (at least 16); timing at least 1000 ms and 64 samples, or until the sample store fills |

**Setup detail:** The runtime `query()` reads rows through a pooled view, built on the first pass
over a storage. In the plain suite the empty pass builds all 20, so the timed call builds none. In
the optimized suite both calls are compiled to loops that use no view, so there is none to build.
The empty pass is a `query()` and not an `each()` because an optimizer can compile one operation and
not the other: a compiled `each()` would build no view for a timed call that stayed a runtime
`query()`. Its target is a `[Position]` literal of its own. The runtime keys its resolution cache by
the target object, so the timed call still finds no entry for its own target.

**Operation:**

```text
query(world, [Position], (e) => sink += e.Position.x)
```

**Rationale:** The first call with a target in a world pays for the resolution: it scans the world's
storages, resolves the target against each one, and stores the result. The literal names a
module-level component, so an optimizer may build it once and pass the same array on every call. In
a reused world every call after the first would then find the cached resolution, as
[across_20arch](#across_20arch) would. Here each call gets a world where this target was never
resolved, so the resolution stays inside the timed call either way. In the plain suite the two
benchmarks run the same code, since an inline target resolves again on every call there. This one
runs it once over a newly built world, so read it against its own history, not against
[across_20arch](#across_20arch).

**Placement:** On Bun, this body reads 0.55 % faster in its home module than alone in a module of
its own (p = 0.014 over ten paired processes). Node and Chromium read no difference.

---

## across_1arch

**Purpose:** Measure a `query()` with an inline target over a single storage.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world, N entities in one storage                                                                   |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
query(world, [Position], (e) => sink += e.Position.x)
```

**Rationale:** The inline array is the shortest way to write the call. In the plain suite, each call
builds a new array, so the runtime finds nothing in its cache and resolves the target again. With
one storage that costs least, and the row loop makes up most of the call. This is the group's
baseline for an inline target: the larger worlds add storages to it, never rows.

---

## across_5arch

**Purpose:** Measure a `query()` with an inline target over 5 storages.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world, N entities split evenly across 5 storages (200 each)                                        |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
query(world, [Position], (e) => sink += e.Position.x)
```

**Rationale:** The same call as [across_1arch](#across_1arch) over the same number of entities, in
five storages. Two costs grow. Each call has four more storages to resolve, enter and leave. The
callback also meets four more kinds of view, because every storage's view has a hidden class of its
own: a read site that saw one kind sees five.

---

## across_10arch

**Purpose:** Measure a `query()` with an inline target over 10 storages.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world, N entities split evenly across 10 storages (100 each)                                       |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
query(world, [Position], (e) => sink += e.Position.x)
```

**Rationale:** The middle of the storage range. Between [across_5arch](#across_5arch) and
[across_20arch](#across_20arch), it shows whether the added cost keeps step with the number of
storages, or is paid once the callback meets more than a few kinds of view.

---

## across_20arch

**Purpose:** Measure a `query()` with an inline target over 20 storages.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world, N entities split evenly across 20 storages (50 each)                                        |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
query(world, [Position], (e) => sink += e.Position.x)
```

**Rationale:** The most storages and the fewest rows in each, so resolving the target and entering
the storages take their largest share of the call. [across_20arch_const](#across_20arch_const) is
the same pass with its resolution cached. In the plain suite, the gap between the two is what the
inline target costs.

---

## across_1arch_const

**Purpose:** Measure a `query()` with a constant target over a single storage.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world, N entities in one storage                                                                   |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
const POSITION_TARGET = [Position]   // module level

query(world, POSITION_TARGET, (e) => sink += e.Position.x)
```

**Rationale:** A target kept in a module-level constant is the form the
[cookbook](../../cookbook.md#hoisting-query-filters) recommends for a call the plugin does not
compile. Every call passes the same array, so every call after the first finds its resolution in the
cache. What is left is the cache lookup, one storage to enter, and the row loop.

---

## across_5arch_const

**Purpose:** Measure a `query()` with a constant target over 5 storages.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world, N entities split evenly across 5 storages (200 each)                                        |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
const POSITION_TARGET = [Position]   // module level

query(world, POSITION_TARGET, (e) => sink += e.Position.x)
```

**Rationale:** The same call as [across_1arch_const](#across_1arch_const) with the entities in five
storages. The cache lookup costs the same whatever the number of storages. The added cost is
entering each storage, and a callback that meets five kinds of view where it met one.

---

## across_10arch_const

**Purpose:** Measure a `query()` with a constant target over 10 storages.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world, N entities split evenly across 10 storages (100 each)                                       |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
const POSITION_TARGET = [Position]   // module level

query(world, POSITION_TARGET, (e) => sink += e.Position.x)
```

**Rationale:** The middle of the storage range for a cached target. It shows whether the cost of
entering a storage grows in step with their number when no resolution is in the way.

---

## across_20arch_const

**Purpose:** Measure a `query()` with a constant target over 20 storages.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world, N entities split evenly across 20 storages (50 each)                                        |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
const POSITION_TARGET = [Position]   // module level

query(world, POSITION_TARGET, (e) => sink += e.Position.x)
```

**Rationale:** The cached counterpart of [across_20arch](#across_20arch) and
[cache_cold](#cache_cold). With 50 rows per storage, entering the storages takes its largest share
of the call, and no resolution hides it. A regression here that
[across_1arch_const](#across_1arch_const) does not show is a per-storage one.

---

## across_1arch_local

**Purpose:** Measure a `query()` over a single storage with an inline target that names a local
binding.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world, N entities in one storage                                                                   |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
const component = Position           // inside the timed function
query(world, [component], (e) => sink += e.Position.x)
```

**Rationale:** Code outside the function cannot name a component bound inside it, so this literal
has to be built where the call stands, on every call. That makes it a different form from
[across_1arch](#across_1arch), whose literal names a module-level component and could be built once.
The runtime treats the two alike. With one storage, the row loop makes up most of the call.

---

## across_20arch_local

**Purpose:** Measure a `query()` over 20 storages with an inline target that names a local binding.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world, N entities split evenly across 20 storages (50 each)                                        |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
const component = Position           // inside the timed function
query(world, [component], (e) => sink += e.Position.x)
```

**Rationale:** The same form as [across_1arch_local](#across_1arch_local), where resolving the
target costs the most. A literal that must be rebuilt on every call is resolved on every call, so
this benchmark pays for 20 storages each time. The pair covers both ends of the range, and the sizes
between them would repeat what [across_5arch](#across_5arch) and [across_10arch](#across_10arch)
show.

---

## helper_call

**Purpose:** Measure a `query()` whose callback calls a function, which makes the body
hazard-bearing.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world, N entities split evenly across 20 storages (50 each)                                        |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
function scale(x) {
    return x * 2
}

query(world, [Position], (e) => sink += scale(e.Position.x))
```

**Rationale:** The call to `scale` is what makes this body hazard-bearing. A call in the body could
spawn past a storage's capacity and reallocate its columns, so code compiled from this pass cannot
hold a column in a local across it. The world and the target are those of
[across_20arch](#across_20arch), and the call is the only difference, so the pair shows what a
hazard costs the pass. `scale` is a module-level function so the call stays a call in the source.
