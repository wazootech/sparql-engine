# Release notes

## 0.6.1

- `CONTAINS`, `STRBEFORE` and `STRAFTER` on long text take time that grows with
  the length of the text. Answers are the same.
- `parseTurtleQuads(text, baseIri, { maxQuads })` stops with a `QuadLimitError`
  as soon as a document has more quads than that. With this option it also stops
  at 20 million characters of IRIs in full, at triple terms more than 1,000 levels
  deep, and at 100 booleans in a row without a space.

## 0.6.0

### Before upgrading from 0.5.x

Some queries return different bindings or counts. Test a copy of your data
before running updates. Keep an untouched export for comparison and recovery.

- Compare representative queries on both versions. Include relative IRIs,
  escaped prefixed names and `IRI()` calls. Check the resolved IRIs against
  stored terms before changing queries or rewriting data. Older versions could
  store IRIs that still hold `/./`, `/../` or a backslash, and percent-encoded
  the result of `IRI()`.
- Inspect annotations that use several properties or nested blocks. Older
  versions could split one block across several reifiers or combine separate
  blocks. Compare the stored `rdf:reifies` links with the original input.
  Recreate the intended blocks in a copy, check inbound links to each old
  reifier, and remove only superseded statements. Preserve named reifiers.
  [Repair fixtures](test/reified-triples-old-data.test.ts) show the old shapes
  and the corresponding updates.
- Find triples with a triple term as their subject, also inside the object of
  an `rdf:reifies` link. Give the inner triple a reifier, link it with
  `rdf:reifies`, and use that reifier as the subject.
  Verify the replacement before deleting the old triple. A combined
  `DELETE/INSERT` can lose data if separate solutions delete the original
  and skip the replacement.

### Query and update changes

- A trailing `VALUES` joins after grouping and `HAVING`. Move it inside
  `WHERE` if it should affect an aggregate's input.
- Relative IRIs use RFC 3986 resolution. Prefixed names decode escapes.
  `IRI()` rejects forbidden characters including `|`, leaving a `BIND`
  target unbound. Turtle directives reject Unicode escapes for characters
  forbidden in IRIs. Invalid surrogate escapes also fail.
- Invalid boolean and numeric literals now raise an effective boolean value
  error. Decimal output uses plain digits without an exponent.
- Triple terms are valid only as objects. `INSERT DATA` rejects triple-term
  subjects. An `INSERT` template skips invalid triples. Each unnamed
  annotation block gets its own reifier. A nested reified triple denotes
  its reifier. Name each reifier in a `DELETE` template.
- Nested `EXISTS` groups see the outer solution. Sibling bindings do not
  leak across groups. Both sides of a nested `MINUS` share bound outer
  variables, so even patterns with disjoint local variables can remove rows.
- In an update with `WITH`, and in a subquery, `GRAPH ?g` now reaches every
  named graph. It used to see only the active graph, so such an update can now
  change more data. Name the graph, or list graphs with `USING NAMED`, to limit
  it.
- A missing named graph produces no solutions. An update with only
  `GRAPH <new> { OPTIONAL { ... } }` in its `WHERE` writes nothing there.
  Put `OPTIONAL` or `FILTER NOT EXISTS` outside `GRAPH` to handle absence.
- Property paths now match blank nodes and triple terms containing variables
  at their endpoints. Paths reuse previously read quads.

### Planning and storage

- `explain()` reports estimates and observed work. Check `matches` for
  `null` before treating it as a number in TypeScript.
- `EXISTS` and `NOT EXISTS` can read only matching data. A store returning
  `false` from `readsNarrowly()` opts into a full read instead. Long joins
  can use `matchAny()` to look up many terms together.
- For shared D1 deployments, upgrade the Worlds packages to 0.16.15 or later
  first. Use a single engine version throughout the application: packages that
  ask for `^0.5.x` install a second copy next to this one. Verify index
  detection, graph selection and stream backpressure before rolling out the
  engine.
