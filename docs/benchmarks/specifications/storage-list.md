# Storage-list benchmarks

Source: [`benchmarks/storage-list.bench.ts`](../../../benchmarks/storage-list.bench.ts)

Shared constants (`N`) are defined in [parameters](parameters.md); the `sink` accumulator is
explained in the [benchmark conventions](../rationale.md#conventions). Why the group exists is in
the [design decisions](../rationale.md#design-decisions).

Each benchmark runs the same callback body over the entities of two or four storages. The group
varies four things:

- **The number of storages**, 2 or 4.
- **The filter and its form.** `filtered` writes the filter in the call. `filtered_const` passes one
  the module builds once. The rest take no filter.
- **A call in the body.** `helper_call` passes each value through a function.
- **How the storages are passed.** A benchmark passes them as one list, `each([a, b], …)`. Its
  `_separate` counterpart makes one `each()` call per storage, in list order, each with its own copy
  of the callback and the same filter.

The rationales below describe the plain suite, where every call is a runtime `each()`. In the
optimized suite, every call is compiled into loops that read columns without a view. One loop runs
per storage, whether the call takes a list or a single storage. A gap between a benchmark and its
counterpart there compares the two ways of compiling the same pass.

Every storage-list benchmark runs against a bare world. Its only storages are the ones the benchmark
lists, each of another archetype that holds `Position`, and they share N entities evenly. The
unfiltered benchmarks therefore visit N rows, and the filtered ones N/2, however the storages are
passed.

Every benchmark here is [net-neutral](../rationale.md#conventions) and reuses one world, built once
per process, timing its calls back to back. Warmup sizes each sample to span at least 200 timer
steps ([timing lifecycle](../rationale.md#conventions)). Every benchmark here ends with
`destroyWorld()`.

- [across_2arch](#across_2arch)
- [across_2arch_separate](#across_2arch_separate)
- [across_4arch](#across_4arch)
- [across_4arch_separate](#across_4arch_separate)
- [helper_call](#helper_call)
- [helper_call_separate](#helper_call_separate)
- [filtered](#filtered)
- [filtered_separate](#filtered_separate)
- [filtered_const](#filtered_const)
- [filtered_const_separate](#filtered_const_separate)

## across_2arch

**Purpose:** Measure an `each()` over a list of 2 storages.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world, N entities split evenly across 2 storages (500 each): Position, plus Buff1 or Buff2         |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
each([a, b], (e) => sink += e.Position.x)
```

**Rationale:** An array literal is how a system names several storages without a query: the caller
picks them, so nothing is resolved. The call enters each storage in turn and runs the row loop
there. The callback meets two kinds of view, because every storage's view has a hidden class of its
own. The body is one field read, so entering the storages and meeting the second view take as large
a share of the call as a real body allows. This is the group's baseline.

---

## across_2arch_separate

**Purpose:** Measure the pass of [across_2arch](#across_2arch) as one `each()` call per storage.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world, N entities split evenly across 2 storages (500 each): Position, plus Buff1 or Buff2         |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
each(a, (e) => sink += e.Position.x)
each(b, (e) => sink += e.Position.x)
```

**Rationale:** The counterpart of [across_2arch](#across_2arch). The two differ only in how the
storages are passed. Here each call has a callback of its own, which meets one kind of view. The gap
between the two is what naming the storages in one list costs or saves.

---

## across_4arch

**Purpose:** Measure an `each()` over a list of 4 storages.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world, N entities split evenly across 4 storages (250 each): Position, plus one of Buff1 to Buff4  |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
each([a, b, c, d], (e) => sink += e.Position.x)
```

**Rationale:** The same call as [across_2arch](#across_2arch) over the same number of entities, in
twice the storages. The call enters two more, and the callback meets two more kinds of view. Set
beside [across_2arch](#across_2arch), it shows what each added storage costs when the number of rows
stays the same.

---

## across_4arch_separate

**Purpose:** Measure the pass of [across_4arch](#across_4arch) as one `each()` call per storage.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world, N entities split evenly across 4 storages (250 each): Position, plus one of Buff1 to Buff4  |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
each(a, (e) => sink += e.Position.x)
each(b, (e) => sink += e.Position.x)
each(c, (e) => sink += e.Position.x)
each(d, (e) => sink += e.Position.x)
```

**Rationale:** The counterpart of [across_4arch](#across_4arch). The two differ only in how the
storages are passed. Each of the four callbacks meets one kind of view, where the single callback of
the list meets four.

---

## helper_call

**Purpose:** Measure an `each()` over a list of storages whose callback calls a function, which
makes the body hazard-bearing.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world, N entities split evenly across 2 storages (500 each): Position, plus Buff1 or Buff2         |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
function scale(x) {
    return x * 2
}

each([a, b], (e) => sink += scale(e.Position.x))
```

**Rationale:** The call to `scale` is what makes this body hazard-bearing. A call in the body could
spawn past the capacity of any listed storage and reallocate its columns. Code compiled from this
pass therefore cannot hold a column in a local across the call. The world and the storages are those
of [across_2arch](#across_2arch), and the call is the only difference, so the pair shows what a
hazard costs the pass. `scale` is a module-level function so the call stays a call in the source.

---

## helper_call_separate

**Purpose:** Measure the pass of [helper_call](#helper_call) as one `each()` call per storage.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world, N entities split evenly across 2 storages (500 each): Position, plus Buff1 or Buff2         |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
each(a, (e) => sink += scale(e.Position.x))
each(b, (e) => sink += scale(e.Position.x))
```

**Rationale:** The counterpart of [helper_call](#helper_call). The two differ only in how the
storages are passed. `scale` is the same function in both, so the gap between them is the list's.

---

## filtered

**Purpose:** Measure an `each()` over a list of storages with an inline filter, writing the optional
component the filter requires.

| Property | Value                                                                                                                                                                                                                   |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world, N entities split evenly across 2 storages (500 each): Position, with Shield optional next to Alive in one and next to Alive and Burning in the other; Shield enabled with `hp = 100` on every second entity |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills                                                                                                                 |

**Operation:**

```text
each([a, b], { all: [Shield] }, (e) => e.Shield.hp -= 1)
```

**Rationale:** The filtered system pass over several storages. `Shield` is optional in both, so the
filter needs a row test. The call resolves the filter against each storage as it enters it, then
tests one flag per row. The two archetypes declare a different number of optional components before
`Shield`, so the filter resolves to another mask in each storage. The filter guarantees `Shield` in
the callback, which writes its column. The write is `hp -= 1` on every call, so the values drift but
every call does the same work.

---

## filtered_separate

**Purpose:** Measure the pass of [filtered](#filtered) as one `each()` call per storage.

| Property | Value                                                                                                                                                                                                                   |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world, N entities split evenly across 2 storages (500 each): Position, with Shield optional next to Alive in one and next to Alive and Burning in the other; Shield enabled with `hp = 100` on every second entity |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills                                                                                                                 |

**Operation:**

```text
each(a, { all: [Shield] }, (e) => e.Shield.hp -= 1)
each(b, { all: [Shield] }, (e) => e.Shield.hp -= 1)
```

**Rationale:** The counterpart of [filtered](#filtered). The two differ only in how the storages are
passed. Both resolve the filter once per storage. The separate calls build the filter object twice
where the list builds it once.

---

## filtered_const

**Purpose:** Measure an `each()` over a list of storages with a filter held in a constant.

| Property | Value                                                                                                                                                                                                                   |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world, N entities split evenly across 2 storages (500 each): Position, with Shield optional next to Alive in one and next to Alive and Burning in the other; Shield enabled with `hp = 100` on every second entity |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills                                                                                                                 |

**Operation:**

```text
const SHIELDED = { all: [Shield] }   // module level

each([a, b], SHIELDED, (e) => e.Shield.hp -= 1)
```

**Rationale:** The same pass as [filtered](#filtered) with the filter built once, the form a module
takes when several systems share a filter. Unlike `query()`, `each()` caches nothing by the filter's
identity: it resolves the filter against each storage on every call. What the constant saves is
building the object. A filter in a constant is also a form of its own to a compiler, since the call
does not show what it holds.

---

## filtered_const_separate

**Purpose:** Measure the pass of [filtered_const](#filtered_const) as one `each()` call per storage.

| Property | Value                                                                                                                                                                                                                   |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world, N entities split evenly across 2 storages (500 each): Position, with Shield optional next to Alive in one and next to Alive and Burning in the other; Shield enabled with `hp = 100` on every second entity |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills                                                                                                                 |

**Operation:**

```text
each(a, SHIELDED, (e) => e.Shield.hp -= 1)
each(b, SHIELDED, (e) => e.Shield.hp -= 1)
```

**Rationale:** The counterpart of [filtered_const](#filtered_const). The two differ only in how the
storages are passed. Every call here takes the same filter object, so neither side builds one.
