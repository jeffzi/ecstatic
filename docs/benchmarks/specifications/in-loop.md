# In-loop benchmarks

Source: [`benchmarks/in-loop.bench.ts`](../../../benchmarks/in-loop.bench.ts)

Shared constants (`N`) are defined in [parameters](parameters.md); the `sink` accumulator is
explained in the [benchmark conventions](../rationale.md#conventions). Why the group exists is in
the [design decisions](../rationale.md#design-decisions).

Each benchmark makes one `each()` pass over `tagArch` and calls one entity op per row on `e.id`, the
entity being visited. `despawn` and `despawn_world` are the exception: they count rows and call the
op on every second one. Every op comes in two forms. The storage form hands the op the storage the
pass iterates. The world form, suffixed `_world`, hands it the world, and the op finds the entity's
storage itself. The other benchmarks share the same pass, so read their ops against each other
rather than as costs on their own. Read `despawn` against `despawn_world`. The debug checks are on,
as in the rest of the suite.

Every world is bare: the `tagArch` storage holds N entities and the world holds nothing else.
`despawn` and `despawn_world` consume the population they run against, so the suite's `manualBench`
helper gives them a fresh world for every call. repset builds it before the call and destroys it
after, both outside the clock. The rest are [net-neutral](../rationale.md#conventions) and reuse one
world, built once per process. Every benchmark here ends with `destroyWorld()`.

- [has](#has)
- [has_world](#has_world)
- [has_array](#has_array)
- [has_array_world](#has_array_world)
- [has_any](#has_any)
- [has_any_world](#has_any_world)
- [enable](#enable)
- [enable_world](#enable_world)
- [enable_values](#enable_values)
- [enable_values_world](#enable_values_world)
- [disable](#disable)
- [disable_world](#disable_world)
- [get_required](#get_required)
- [get_required_world](#get_required_world)
- [get_optional](#get_optional)
- [get_optional_world](#get_optional_world)
- [set_required](#set_required)
- [set_required_world](#set_required_world)
- [set_optional](#set_optional)
- [set_optional_world](#set_optional_world)
- [set_record](#set_record)
- [set_record_world](#set_record_world)
- [despawn](#despawn)
- [despawn_world](#despawn_world)

## has

**Purpose:** Measure a single-component `has()` on the row being visited.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world with N entities (Position; Alive and Shield optional, both enabled on every row)             |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
each(storage, (e) => {
    if (has(storage, e.id, Alive)) sink += 1
})
```

**Rationale:** Baseline for the group's reads. The call checks the entity's generation and its
storage, then reads its row from the sparse array. It looks the component's presence bit up in a map
and tests that bit in the row's mask. Only the mask test depends on the row's data. The generation
check and the storage check validate the id, the sparse read finds the row the pass is already on,
and the map lookup finds the component's bit.

---

## has_world

**Purpose:** Measure a single-component `has()` that is handed the world.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world with N entities (Position; Alive and Shield optional, both enabled on every row)             |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
each(storage, (e) => {
    if (has(world, e.id, Alive)) sink += 1
})
```

**Rationale:** Differs from [`has`](#has) in how the storage is found. The call reads it from the
world's table of owning storages, after the generation check, and skips the check that the entity
belongs to the storage it was given. The bit lookup and the mask test are the same.

---

## has_array

**Purpose:** Measure `has()` over a list of two components.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world with N entities (Position; Alive and Shield optional, both enabled on every row)             |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
each(storage, (e) => {
    if (has(storage, e.id, [Alive, Shield])) sink += 1
})
```

**Rationale:** The list form takes a path of its own. It loops over the list, looks up one bit per
component, and combines them into a mask that the row must match in full. The callback also builds
the list again on every row, as code that writes the list in place does.

---

## has_array_world

**Purpose:** Measure the list form of `has()` that is handed the world.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world with N entities (Position; Alive and Shield optional, both enabled on every row)             |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
each(storage, (e) => {
    if (has(world, e.id, [Alive, Shield])) sink += 1
})
```

**Rationale:** Differs from [`has_array`](#has_array) before the list is read: the storage comes
from the world's table of owning storages, with no ownership check. The loop over the list and the
full match are the same.

---

## has_any

**Purpose:** Measure `hasAny()` over a list of two components.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world with N entities (Position; Alive and Shield optional, both enabled on every row)             |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
each(storage, (e) => {
    if (hasAny(storage, e.id, [Alive, Shield])) sink += 1
})
```

**Rationale:** `hasAny()` builds the same combined mask as [`has_array`](#has_array) and accepts a
row that matches any bit of it. A change in this benchmark alone points at `hasAny()` itself; a
change in both points at the mask they share.

---

## has_any_world

**Purpose:** Measure `hasAny()` that is handed the world.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world with N entities (Position; Alive and Shield optional, both enabled on every row)             |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
each(storage, (e) => {
    if (hasAny(world, e.id, [Alive, Shield])) sink += 1
})
```

**Rationale:** Differs from [`has_any`](#has_any) before the list is read: the storage comes from
the world's table of owning storages, with no ownership check. The combined mask and its test are
the same.

---

## enable

**Purpose:** Measure `enable()` with no values on the row being visited.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world with N entities (Position; Alive and Shield optional, both disabled)                         |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
each(storage, (e) => {
    enable(storage, e.id, Alive)
})
```

**Rationale:** The pure bit flip. After resolving the entity, the call rejects relations, looks up
the presence bit, and writes the row's mask. The write happens whether or not the bit changes, so
every call after the first does the same work. The storage has no filtered iteration to keep up to
date, so that refresh costs one length check here.

---

## enable_world

**Purpose:** Measure `enable()` with no values that is handed the world.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world with N entities (Position; Alive and Shield optional, both disabled)                         |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
each(storage, (e) => {
    enable(world, e.id, Alive)
})
```

**Rationale:** Differs from [`enable`](#enable) in the first step: the storage comes from the
world's table of owning storages, with no ownership check. The relation check, the bit lookup and
the mask write are the same.

---

## enable_values

**Purpose:** Measure `enable()` that also writes a field.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world with N entities (Position; Alive and Shield optional, both disabled)                         |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
each(storage, (e) => {
    enable(storage, e.id, Shield, { hp: 1 })
})
```

**Rationale:** Adds the values path to [`enable`](#enable). The callback builds a record per row,
and the call reads each declared field from it. After each read, the call resolves the row again
before the write; only debug checks also test that the entity is still alive. The mask write
follows, as in the bit flip.

---

## enable_values_world

**Purpose:** Measure `enable()` with values that is handed the world.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world with N entities (Position; Alive and Shield optional, both disabled)                         |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
each(storage, (e) => {
    enable(world, e.id, Shield, { hp: 1 })
})
```

**Rationale:** Differs from [`enable_values`](#enable_values) in the first step only: the storage
comes from the world's table of owning storages, with no ownership check. The field writes go
through the storage in both.

---

## disable

**Purpose:** Measure `disable()` on the row being visited.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world with N entities (Position; Alive and Shield optional, both enabled on every row)             |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
each(storage, (e) => {
    disable(storage, e.id, Alive)
})
```

**Rationale:** The counterpart of [`enable`](#enable), with one more map lookup: `disable()` reads
the inverted bit it clears the mask with, and the bit itself to refresh filtered iteration. It
leaves the component's fields alone. The mask is written whether or not the bit changes, so every
call after the first does the same work.

---

## disable_world

**Purpose:** Measure `disable()` that is handed the world.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world with N entities (Position; Alive and Shield optional, both enabled on every row)             |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
each(storage, (e) => {
    disable(world, e.id, Alive)
})
```

**Rationale:** Differs from [`disable`](#disable) in the first step: the storage comes from the
world's table of owning storages, with no ownership check. Both bit lookups and the mask write are
the same.

---

## get_required

**Purpose:** Measure `get()` of a required component's field on the row being visited.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world with N entities (Position; Alive and Shield optional, both disabled)                         |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
each(storage, (e) => {
    sink += get(storage, e.id, Position.x)
})
```

**Rationale:** The view offers the same value as `e.Position.x`, so this prices reading it by id
instead. The call resolves the entity, checks that the storage has the component, finds no presence
bit to test, then looks up the component's columns and the field's column. It also checks whether
the field is a boolean to decode.

---

## get_required_world

**Purpose:** Measure `get()` of a required field that is handed the world.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world with N entities (Position; Alive and Shield optional, both disabled)                         |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
each(storage, (e) => {
    sink += get(world, e.id, Position.x)
})
```

**Rationale:** Differs from [`get_required`](#get_required) in the first step: the storage comes
from the world's table of owning storages, with no ownership check. The column lookups are the same.

---

## get_optional

**Purpose:** Measure `get()` of an optional component's field on the row being visited.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world with N entities (Position; Alive and Shield optional, both enabled on every row)             |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
each(storage, (e) => {
    sink += get(storage, e.id, Shield.hp)
})
```

**Rationale:** Adds one step to [`get_required`](#get_required). The presence bit exists, so the
call also tests it in the row's mask and would throw if the component were disabled. That check runs
in debug builds only.

---

## get_optional_world

**Purpose:** Measure `get()` of an optional field that is handed the world.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world with N entities (Position; Alive and Shield optional, both enabled on every row)             |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
each(storage, (e) => {
    sink += get(world, e.id, Shield.hp)
})
```

**Rationale:** Differs from [`get_optional`](#get_optional) in the first step: the storage comes
from the world's table of owning storages, with no ownership check. The enabled check and the column
lookups are the same.

---

## set_required

**Purpose:** Measure `set()` of a required component's field on the row being visited.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world with N entities (Position; Alive and Shield optional, both disabled)                         |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
each(storage, (e) => {
    set(storage, e.id, Position.x, 1)
})
```

**Rationale:** The write counterpart of [`get_required`](#get_required), with the same column
lookups and the same boolean check, here to encode the value. The call also tells a field descriptor
from a component and rejects a write to a relation's target.

---

## set_required_world

**Purpose:** Measure `set()` of a required field that is handed the world.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world with N entities (Position; Alive and Shield optional, both disabled)                         |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
each(storage, (e) => {
    set(world, e.id, Position.x, 1)
})
```

**Rationale:** Differs from [`set_required`](#set_required) in the first step: the storage comes
from the world's table of owning storages, with no ownership check. The guards, the column lookups
and the write are the same.

---

## set_optional

**Purpose:** Measure `set()` of an optional component's field on the row being visited.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world with N entities (Position; Alive and Shield optional, both enabled on every row)             |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
each(storage, (e) => {
    set(storage, e.id, Shield.hp, 1)
})
```

**Rationale:** Adds the enabled check to [`set_required`](#set_required). The presence bit exists,
so a debug build tests it in the row's mask before the write and would throw if the component were
disabled.

---

## set_optional_world

**Purpose:** Measure `set()` of an optional field that is handed the world.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world with N entities (Position; Alive and Shield optional, both enabled on every row)             |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
each(storage, (e) => {
    set(world, e.id, Shield.hp, 1)
})
```

**Rationale:** Differs from [`set_optional`](#set_optional) in the first step: the storage comes
from the world's table of owning storages, with no ownership check. The enabled check and the write
are the same.

---

## set_record

**Purpose:** Measure `set()` of two fields through a record.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world with N entities (Position; Alive and Shield optional, both disabled)                         |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
each(storage, (e) => {
    set(storage, e.id, Position, { x: 1, y: 2 })
})
```

**Rationale:** The record form takes a path of its own. The callback builds a record per row, and
the call turns it into a list of entries. The call then checks that the entity is still alive and
resolves the column of each field separately. A regression here and not in
[`set_required`](#set_required) points at the record handling.

---

## set_record_world

**Purpose:** Measure the record form of `set()` that is handed the world.

| Property | Value                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Setup    | Bare world with N entities (Position; Alive and Shield optional, both disabled)                         |
| Warmup   | At least 250 ms and 16 samples; timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
each(storage, (e) => {
    set(world, e.id, Position, { x: 1, y: 2 })
})
```

**Rationale:** Differs from [`set_record`](#set_record) in the first step: the storage comes from
the world's table of owning storages, with no ownership check. The entry list and the writes are the
same.

---

## despawn

**Purpose:** Measure `despawn()` of the entity being visited, for every second row.

| Property | Value                                                                                                                                      |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Setup    | Bare world with N entities (Position; Alive and Shield optional, both disabled), then one read-only `each()` pass                          |
| Warmup   | Fresh world per call; until 1000 samples or 3000 ms (at least 16); timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
let count = 0
each(storage, (e) => {
    count += 1
    if (count % 2 === 0) despawn(storage, e.id)
})
sink += count
```

**Rationale:** The call checks the generation and the storage, reads the row from the sparse array,
moves the last row into the gap, and puts the slot on the freelist. Skipping every second entity
keeps a survivor in the last row, so each despawn moves a row.
[`each_with_despawn`](iteration.md#each_with_despawn) runs the same pass over the tracked archetype,
where each move copies four columns instead of three.

---

## despawn_world

**Purpose:** Measure `despawn()` that is handed the world.

| Property | Value                                                                                                                                      |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Setup    | Bare world with N entities (Position; Alive and Shield optional, both disabled), then one read-only `each()` pass                          |
| Warmup   | Fresh world per call; until 1000 samples or 3000 ms (at least 16); timing at least 1000 ms and 64 samples, or until the sample store fills |

**Operation:**

```text
let count = 0
each(storage, (e) => {
    count += 1
    if (count % 2 === 0) despawn(world, e.id)
})
sink += count
```

**Rationale:** Differs from [`despawn`](#despawn) before the row is removed: the storage comes from
the world's table of owning storages, with no ownership check. The swap and the freelist push are
the same.
