# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Add the `ecstatic/vite` plugin, which speeds up eligible `each()` and `query()` calls by compiling
  them at build time, along with eligible operations on the current entity inside a compiled
  `each()`

### Changed

- **Breaking:** Require TypeScript 7.1 or a later 7.x, and Vite 8, wherever either is installed next
  to ecstatic, even in an app that does not use `ecstatic/vite`. npm refuses to install other
  versions: move TypeScript and Vite into these ranges, or install with `--legacy-peer-deps`
- **Breaking:** Keep a field's current value when the record passed to `set` holds `undefined` for
  it, instead of overwriting it. To clear a ref field, use the single-field form:
  `set(storage, id, Comp.field, undefined)`
- **Breaking:** Ignore a property the component does not declare in the record passed to `set`,
  instead of throwing. TypeScript still rejects one written in a record literal
- **Breaking:** Reject every `Object.prototype` member name (`__proto__`, `constructor`, `toString`,
  and the rest) as a component name in `archetype()` and `Archetype()`. Rename any component that
  uses one
- **Breaking:** Reject two different components with the same name in `archetype()` and
  `Archetype()`, instead of letting the second replace the first. If two copies of ecstatic are
  installed, keep only one; otherwise rename one of the components
- **Breaking:** Reject an array as a component or relation field's default, as an object already is.
  Declare the field with `ref()` and set it on each entity
- **Breaking:** Reject `__proto__` as a field name in components, relations, and resources.
  Components and relations also reject every other `Object.prototype` member name (`constructor`,
  `toString`, and the rest) and names starting with `__ecstatic_`. Relations also reject
  `isRelation` and `constraints`. Rename any field that uses one
- **Breaking:** Reject an assignment to a view's component slot (`e.Position = {...}`), which did
  not save the values and broke later passes. Write the component's fields instead:
  `e.Position.x = 1`
- **Breaking:** Reject, at compile time, a relation in the record passed with a typed storage to
  `enable` or `enableMany`. Those calls never linked the relation: use `link()` and `unlink()`
  instead
- **Breaking:** Read each value in the record passed to `enableMany` once per call and give it to
  every entity, so a getter no longer gives each entity its own value. Without an ID list, call
  `enableMany(storage, { Shield: true })`, then write the field in `each(storage, [Shield], ...)`.
  With one, loop over the IDs and call `enable(storage, id, Shield, { ... })`
- **Breaking:** Type a field declared `0 as EntityId` as `EntityId` instead of `number`, so reading
  it gives an ID `alive()` accepts. Pass an `EntityId` when writing the field
- Include a view's `id`, component fields, and optional components in `Object.keys`,
  `JSON.stringify`, and spread, which used to leave them out
- Reduce the cost of disabling a component, spawning into a despawned entity's slot, and linking an
  entity to the target it already has

### Fixed

- Keep every value and link a call writes when a getter in its record spawns an entity, despawns one
  the call does not name, or returns a different value on a second read
- Throw, while debug checks are active, when a getter in a call's record despawns an entity the call
  names, relation targets included
- Add no entity when `spawn` or `spawnMany` throws, and leave the component disabled when a getter
  in the record passed to `enable` throws
- Store the values of a class instance's accessors when it is the record passed to `set`, instead of
  dropping them
- Treat every ID a slot has held as dead while the slot is empty, and stop treating ID 0 as alive in
  a world that has not spawned yet
- Stop `querySources` from looping forever when its callback links the source to the target it
  already has, and keep that source's place in the order
- Throw when `querySources` gets a callback that is not a function, even when the target is dead or
  has no sources
- Share an instance of an `Array`, `Date`, `Map`, or `Set` subclass held in a resource, instead of
  copying it into a plain container
- Accept an identical re-declaration of a component or resource whose default holds `NaN`, or of a
  resource whose default holds an invalid `Date`
- Throw an error that names the resource when a value given to `resource` or `setResource` contains
  itself, instead of overflowing the stack
- Keep an archetype's components and a relation's constraints unchanged when the array passed to
  `archetype()`, `Archetype()`, or `relation()` is modified afterwards

## [0.5.0] - 2026-10-16

### Added

- Export `DEBUG` so application code can branch on whether debug checks are active

### Changed

- Return the existing registration instead of throwing when `component()`, `components()`,
  `relation()`, or `resource()` re-declares a name with an equal shape
- **Breaking:** Read the debug opt-out from a bare `NDEBUG` global define instead of
  `process.env.NDEBUG`. Set `define: { NDEBUG: "true" }` in esbuild/Vite, or, without a bundler, set
  `globalThis.NDEBUG = true` before the package is first imported
- **Breaking:** Lower the limits to 1,048,576 entities per world (was 16,777,216) and 1,023
  generations per slot (was 536,870,911). A dead ID now matches a live entity again once its slot
  has been recycled 1,023 times
- Speed up `get`, `despawn`, and `alive` on recycled slots
- Speed up view field access in `each` and `query` when components share field names

### Fixed

- Stop package imports from failing at load time in browsers and bundlers
- Stop `spawn` and `despawn` from allocating on V8 after a slot has been recycled many times
- Stop `alive` and `despawn` from accepting a dead ID while its slot is empty after using all 1,023
  generations

## [0.4.0] - 2026-08-10

### Added

- Add resources: world-scoped singletons declared with `resource()` and accessed with
  `getResource()`, `setResource()`, and `resetResource()`
- Add relations: links between entities declared with `relation()`, set at spawn or with
  `link()`/`unlink()`, and read from either end with `getTarget()` or `querySources()`,
  `getSources()`, `hasSources()`, and `countSources()`
- Add class-declared archetypes: extend `Archetype(…)` to give an archetype a name that appears in
  types
- Add archetype-typed entity IDs: `EntityId<Ship>` and `With<Position>` check relation targets and
  `ref` fields at compile time
- Add world-scoped despawn: `despawnMany(world, ids)` despawns entities spanning several archetypes
  in one call, and `despawnMany(world)` despawns every live entity

### Removed

- Stop exporting the `ArchetypeDescriptor` type; `class Ship extends Archetype(…) {}` is the one way
  to name an archetype. Generic helpers constrain on `Storage` instead (`<S extends Storage>`,
  reading the archetype back via `S["archetype"]`)
- Stop exporting internal types (`ComponentDescriptor`, `ComponentFields`, `FieldDescriptor`,
  `FieldValue`, `EachView`, `ViewApplyFilter`, `QueryView`, `SpawnOverrides`,
  `OptionalOverridesFor`, `RelationConstraints`, `RelationDescriptor`, `RelationFields`,
  `ResourceFields`) and the `getRelationMeta` accessor

## [0.3.0] - 2026-08-08

### Added

- Add optional components: declare them in an archetype, toggle them with `enable`/`disable` and
  `enableMany`/`disableMany`, and test them with `has` and `hasAny`
- Add `each` filters and multi-storage iteration: `each` accepts an `{all, any, none}` filter and an
  array of storages to iterate across archetypes in one pass
- Add cross-archetype iteration: `query()` iterates entities across every archetype matching a
  filter

## [0.2.0] - 2026-07-31

### Added

- Add component schemas with typed fields, composed into archetypes
- Add entity spawning and despawning, singly or in batches, with per-entity overrides
- Add typed read and write access to component fields
- Add entity iteration over an archetype's live entities
- Add generational entity IDs that detect stale references to despawned entities
- Add world lifecycle management: creation, archetype registration, and destruction

[Unreleased]: https://github.com/jeffzi/ecstatic/compare/v0.5.0...HEAD
[0.5.0]: https://github.com/jeffzi/ecstatic/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/jeffzi/ecstatic/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/jeffzi/ecstatic/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/jeffzi/ecstatic/releases/tag/v0.2.0
