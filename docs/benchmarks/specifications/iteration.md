# Iteration benchmarks

Source: [`benchmarks/iteration.bench.ts`](../../../benchmarks/iteration.bench.ts), with the
`throughput` and `frame` bodies in [`benchmarks/systems.ts`](../../../benchmarks/systems.ts)

Shared constants (`N`, the 5x world, `DT`) are defined in [parameters](parameters.md); the `sink`
accumulator is explained in [rationale](../rationale.md#conventions).

`throughput` and `frame` each have an inlined twin in the [reference group](reference.md): a
hand-written column loop that does the same work without calling `each()`.

Every iteration benchmark runs against a bare world, so the numbers reflect per-entity throughput
rather than world size. A bare world has no idle background population: every entity belongs to a
storage the benchmark iterates. [`frame`](#frame) iterates nine storages, one of them the background
storage.

`each_with_despawn` and `deferred_despawn` consume the population they run against, so the suite's
`manualBench` helper gives them a fresh world for every call: repset builds it before the call and
destroys it after, both outside the clock. The rest are [net-neutral](../rationale.md#conventions)
and reuse one world, built once per process, timing their calls back to back. Warmup sizes each
sample to span at least 200 timer steps; a fresh-world benchmark's timed samples can span fewer
([timing lifecycle](../rationale.md#conventions)). Every benchmark here ends with `destroyWorld()`.
The tracked archetype also declares the optional Alive tag, but no benchmark here enables it.

- [throughput](#throughput)
- [helper_call](#helper_call)
- [post_churn_throughput](#post_churn_throughput)
- [frame](#frame)
- [each_chained](#each_chained)
- [each_with_despawn](#each_with_despawn)
- [deferred_despawn](#deferred_despawn)
- [soa_1field](#soa_1field)
- [soa_2field](#soa_2field)
- [soa_5field](#soa_5field)
- [soa_10field](#soa_10field)

## throughput

**Purpose:** Measure raw per-entity `each()` throughput with a minimal workload.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world with N entities (Position, Velocity)                                                         |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
each(storage, (e) => {
    e.Position.x += e.Velocity.dx * DT
    e.Position.y += e.Velocity.dy * DT
})
```

**Rationale:** Establishes the iteration baseline. One archetype, every entity visited, two field
reads and two writes per entity. Overhead beyond the arithmetic is `each()` dispatch and view
rebinding. The inlined twin is [`inlined_throughput`](reference.md#inlined_throughput).

---

## helper_call

**Purpose:** Measure `each()` throughput when the callback calls a function, which makes the body
hazard-bearing.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world with N entities (Position, Velocity)                                                         |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
function advance(x, dx) {
    return x + dx * DT
}

each(storage, (e) => {
    e.Position.x = advance(e.Position.x, e.Velocity.dx)
})
```

**Rationale:** The call to `advance` is what makes this body hazard-bearing. A call in the body
could spawn past the storage's capacity and reallocate its columns, so the optimizer compiles such a
body in realloc-safe mode: it re-reads each column through the storage's component record on every
access instead of holding it in a local. The call is the body's only hazard, so set beside
[throughput](#throughput) this benchmark shows what realloc-safe mode costs a plain field update.
`advance` is a module-level function so the call stays a call in the source; inlining it by hand
would make the body hazard-free again.

---

## post_churn_throughput

**Purpose:** Measure `each()` iteration throughput on a world fragmented by sustained entity churn.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world with N entities (Position, Velocity), churned                                                |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Setup detail:** After the initial spawn, runs 5 churn rounds. Each round collects every 3rd entity
via `each()`, despawns them, then respawns the same count. This scrambles dense array ordering via
swap-and-pop and exercises freelist recycling without changing the final entity count.

**Operation:**

```text
each(storage, (e) => {
    e.Position.x += e.Velocity.dx * DT
    e.Position.y += e.Velocity.dy * DT
})
```

**Rationale:** Identical body to `throughput` but on a heavily churned world. Detects regressions
where swap-and-pop reorganization or generational ID recycling degrades iteration performance. A
delta from `throughput` indicates the dense array develops cache-unfriendly patterns under sustained
churn. Inspired by the `IteratePathological` benchmark in EnTT, a C++ ECS library.

---

## frame

**Purpose:** Measure a frame of nine `each()` systems, one per archetype, run back to back.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world, N default-valued entities in each of the nine storages below                                |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Setup detail:** The nine archetypes and the system run over each, in frame order:

| Archetype     | Components                                    | System                                                     |
| ------------- | --------------------------------------------- | ---------------------------------------------------------- |
| `trackedArch` | Position, Velocity, Alive (optional)          | the `throughput` body                                      |
| `bgArch`      | Health, Armor, Aggro (optional)               | `heal`: `hp += def * DT`                                   |
| `spawnArch`   | Position, Alive (optional)                    | `drift`: `x += DT`                                         |
| `tagArch`     | Position, Alive (optional), Shield (optional) | `climb`: `y += x * DT`                                     |
| `chainArch`   | A, B, C, D, E                                 | `relay`: `B.v += A.v * DT`, `D.v += C.v * DT`, `E.v += DT` |
| `soa1Arch`    | F1                                            | `tick`: `a += DT`                                          |
| `soa2Arch`    | F2                                            | `accrue`: `a += b * DT`                                    |
| `soa5Arch`    | F5                                            | `pulse`: `a += b * DT`, `c += d * DT`, `e += DT`           |
| `soa10Arch`   | F10                                           | `sweep`: `a += b * DT`, `c += d * DT`, ..., `i += j * DT`  |

Every update adds `DT`, or a field the system never writes times `DT`, so no value shrinks toward
the subnormal range, however many times the frame runs.

**Operation:**

```text
throughput(tracked); heal(bg); drift(spawn); climb(tag); relay(chain)
tick(soa1); accrue(soa2); pulse(soa5); sweep(soa10)
# each system is one each(storage, (e) => ...) call with the update above
```

**Rationale:** The other iteration benchmarks time one or a few callbacks over one archetype. The
callback call site inside `each()` sees at most a handful of callbacks and a single view shape. A
real frame runs many systems through that same call site. Here it sees nine callbacks and nine view
shapes, so a regression in how `each()` handles many callbacks at one call site shows up here first.
The inlined twin is [`inlined_frame`](reference.md#inlined_frame).

---

## each_chained

**Purpose:** Measure per-pass overhead when 4 sequential `each()` calls propagate values A → B → C →
D → E.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world, N entities with components A-E                                                              |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
each(storage, (e) => e.B.v = e.A.v)
each(storage, (e) => e.C.v = e.B.v)
each(storage, (e) => e.D.v = e.C.v)
each(storage, (e) => e.E.v = e.D.v)
```

**Rationale:** Four `each()` passes over the same archetype measure per-call dispatch overhead. Each
pass reads the column the previous pass wrote, which is the dependent-pass shape of a real system
chain. Because the archetype carries five components, the bound view is wider than `throughput`'s —
the pair brackets how view width affects per-entity cost.

---

## each_with_despawn

**Purpose:** Measure `each()` iteration cost when every other entity is despawned mid-iteration.

| Property | Value                                                                                                                                      |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Setup    | Bare world with N entities (Position, Velocity), then one read-only `each()` pass                                                          |
| Warmup   | Fresh world per call; until 1000 samples or 3000 ms (at least 16); timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
let count = 0
each(storage, (e) => {
    count += 1
    if (count % 2 === 0) {
        despawn(storage, e.id)
    }
})
sink += count
```

**Rationale:** `each()` walks rows from the last to the first, which is what makes despawning during
iteration safe: swap-and-pop moves a row the traversal has already passed. This benchmark drives
that path under load, so a regression in the traversal's swap-and-pop handling shows up as a timing
change. It measures only cost; the unit tests own the correctness of the traversal.

---

## deferred_despawn

**Purpose:** Measure the deferred-cleanup idiom — collect dead entities during `each()`, then flush
them with one batch `despawnMany()` after the loop.

| Property | Value                                                                                                                                      |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Setup    | Bare world with N entities (Position, Velocity), then one collect + flush cycle and a respawn back to N                                    |
| Warmup   | Fresh world per call; until 1000 samples or 3000 ms (at least 16); timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
// dead: buffer reused across iterations, emptied after each flush

let seen = 0
each(storage, (e) => {
    seen += 1
    if (seen % 2 === 0) {
        dead.push(e.id)
    }
})
despawnMany(storage, dead)
dead.length = 0
```

**Rationale:** `each_with_despawn` pins inline despawn during iteration; this benchmark pins the
collect-then-flush alternative, where systems mark the dead into a reused buffer and a cleanup pass
flushes them after the loop. The body empties the buffer after each flush instead of replacing it,
which is required for correctness: IDs left behind would be handed to the next iteration's
`despawnMany` as already-dead entities. The flush input is also what distinguishes this from
[`many/despawn_half`](batch.md#despawn_half). That benchmark shuffles its ID list to defeat
sequential access. IDs collected during `each()` arrive in descending dense order instead, so the
flush's generation checks and freelist pushes walk the entity arrays sequentially. That is the input
shape this idiom actually produces in a frame.

---

## soa_1field

**Purpose:** Measure field-read throughput for a 1-field component.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world, N entities with F1                                                                          |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
each(storage, (e) => sink += e.F1.a)
```

**Rationale:** One array read per entity, the smallest field count in the family.

The `soa_*` family varies only how many fields of one component the pass reads: 1, 2, 5, then 10.
The spread is not monotonic in field count, so track each benchmark against its own history rather
than reading the gap between neighbors as a per-field price.

---

## soa_2field

**Purpose:** Measure field-read throughput for a 2-field component.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world, N entities with F2                                                                          |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
each(storage, (e) => sink += e.F2.a + e.F2.b)
```

**Rationale:** Two array reads per entity.

---

## soa_5field

**Purpose:** Measure field-read throughput for a 5-field component.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world, N entities with F5                                                                          |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
each(storage, (e) => sink += e.F5.a + e.F5.b + e.F5.c + e.F5.d + e.F5.e)
```

**Rationale:** Five array reads per entity.

**Placement:** This body reads faster in its home module than alone in a module of its own: 0.75 %
on Bun and 0.26 % on Node, over 20 alternating pairs of processes each. Compare readings of this
benchmark with each other, not with a copy of its body measured elsewhere.

---

## soa_10field

**Purpose:** Measure field-read throughput for a 10-field component.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world, N entities with F10                                                                         |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
each(storage, (e) => sink += e.F10.a + e.F10.b + ... + e.F10.j)
```

**Rationale:** Ten array reads per entity, one from each of ten separate column arrays.

**Placement:** On Bun, this body reads 1.1 % faster in its home module than alone in a module of its
own (20 alternating pairs of processes). Compare Bun readings of this benchmark with each other, not
with a copy of its body measured elsewhere.
