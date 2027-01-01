---
title: API Contracts & Interface Specs
layout: default
---

# API Contracts & Interface Specs

The public surface is small and stable: one engine class implementing one
interface, typed request/response envelopes, one in-repo store implementation,
and a term-utility layer. The complete export list (verified against the
exports of `src/mod.ts`) is at the end of this page.

## The engine interface

```typescript
// src/sparql-engine-interface.ts
export interface SparqlEngineInterface {
  explain?(request: ExplainRequest): Promise<QueryPlan>;
  execute(request: SparqlRequest): Promise<SparqlResponse>;
}

export interface SparqlRequest {
  query: string; // raw SPARQL query or update string
  baseIri?: string; // base for relative IRIs; the query's BASE directive wins (Fork B, #117)
  timeoutMs?: number; // aborts execution after this many milliseconds (defaults to 30 seconds)
  maxRows?: number; // most rows evaluation may produce (no limit by default)
  signal?: AbortSignal; // aborts the request; execute() rejects with the signal's reason
}

export interface ExplainRequest extends SparqlRequest {
  analyze?: boolean; // run the query and add what it did to the plan
}
```

`WazooSparqlEngine.explain(request)` returns a JSON-compatible `QueryPlan`.
The interface makes this method optional so existing adapters still work.
Only read queries are accepted. The plan lists scans in WHERE evaluation order,
including nested groups and subqueries. It excludes final result construction
and synchronous EXISTS probes. Scans and warnings inside `GRAPH` have the graph's
name in `graph`. With `analyze: true` it runs the whole query, and
adds `rows` to each pattern and `work` to the plan: `storeReads`, `quadsRead`
and `rowsBuilt` of the request, `EXISTS` included. Then `matches` counts only what
was read of a pattern, which can be what was looked up, and is `null` for a pattern
that was not read. See [Explaining queries](https://github.com/wazootech/sparql-engine/blob/main/README.md#explaining-queries).

`execute()` runs a request. It parses the request, dispatches queries to
`SparqlEvaluator.evaluateQuery()` and updates to
`UpdateEvaluator.executeUpdate()`, and returns a discriminated union:

`baseIri` is the base for relative IRIs (`<...>` in the query text,
`IRI()`/`URI()`, relative `PREFIX` IRIs, and relative `LOAD` sources). They
resolve by RFC 3986 with no other normalization, and an IRI with a scheme is
never changed. The query's own `BASE` directive wins when both are present
(decision #117, Fork B — the directive is authoritative per SPARQL §4.2,
matching Comunica).

`IRI()` gives an error, so an unbound value, for text with a character that
`<...>` can't hold: U+0000 to U+0020 and `< > " { } | \ ^` or a backtick.

### Execution limits

`maxRows` and `timeoutMs` limit one request. Set both limits when you run
queries you didn't write. A request that reaches either one rejects with
`SparqlLimitError`:

```typescript
try {
  await engine.execute({ query, maxRows: 100_000, timeoutMs: 5_000 });
} catch (error) {
  if (error instanceof SparqlLimitError) {
    error.kind; // "rows" or "time"
    error.limit; // the limit that was reached
  }
}
```

`errorKind` is always `"sparql-limit"`, for callers that cannot rely on
`instanceof` across bundles.

- **`maxRows`** counts the rows that evaluation builds, not the rows in the
  result, and adds them up over the whole request, subqueries and `EXISTS`
  included. Triple patterns, joins, `OPTIONAL`, `BIND`, `VALUES`, and property
  paths build rows, and so do the triples of `CONSTRUCT`, `DESCRIBE`, and update
  templates, and the triples an update finds to delete. `FILTER`, `MINUS`,
  grouping, sorting, and `LIMIT` do not lower the count.

  It also sets how much a request may read, hold, and compute: each row of the
  limit makes room for a row of ordinary size. A request over long text, wide
  rows, or many more triples than it returns can reach the limit with fewer
  rows. The triples that a store other than `MemoryStore` streams count as they
  arrive, and the engine closes the stream (`destroy()`, where it has one) when
  they reach the limit.

- **`timeoutMs`** is checked while the request evaluates, and at each scan of
  the store, so a query that never yields still stops near its deadline. The
  default of 30 seconds is checked the same way.
- **`signal`** is checked at the same points. Work that never yields does not
  let anything else abort the signal, so it is not a substitute for a limit.

Limits apply to each request, so a service should also bound how many requests it
runs at once.

An update that reaches a limit before it commits writes nothing. With
`createTransaction` its transaction is rolled back. Without it, setting
`maxRows` or `timeoutMs` makes the engine hold all changes of the request and
write them together at the end. With neither set, it writes each change as it
goes, and the changes made before the default time limit passes stay. A time limit that passes while an asynchronous `commit()` is under
way rejects the request, but that commit may still complete.

```typescript
export type SparqlResponse =
  | { kind: "select"; data: SparqlSelectResults }
  | { kind: "ask"; data: SparqlAskResults }
  | { kind: "construct"; data: SparqlConstructResults }
  | { kind: "void" }; // SPARQL updates always resolve to void
```

### Result shapes

```typescript
// SELECT
interface SparqlSelectResults {
  head: { vars: string[]; link?: string[] | null };
  results: { bindings: SparqlBinding[] };
}
type SparqlBinding = Record<string, SparqlValue>; // variable name → value

// ASK
interface SparqlAskResults {
  head: { link?: string[] | null };
  boolean: boolean;
}

// CONSTRUCT / DESCRIBE
interface SparqlConstructResults {
  quads: rdfjs.Quad[]; // RDF/JS quads, graph deduped
}
```

[`SparqlValue`](https://github.com/wazootech/sparql-engine/blob/main/src/sparql-engine-interface.ts) is the
wire value format ([SPARQL 1.1](https://www.w3.org/TR/sparql11-query/) results
JSON shape, plus RDF 1.2 extensions):

```typescript
type SparqlValue =
  | { type: "uri"; value: string }
  | { type: "bnode"; value: string }
  | {
      type: "literal";
      value: string;
      "xml:lang"?: string;
      "its:dir"?: "ltr" | "rtl";
      datatype?: string;
    }
  | {
      type: "triple";
      value: {
        subject: SparqlValue;
        predicate: SparqlValue;
        object: SparqlValue;
      };
    };
```

[`rdfTermToSparqlValue()`](https://github.com/wazootech/sparql-engine/blob/main/src/term/convert.ts)
(`src/term/convert.ts`) is the only place RDF/JS terms become
[`SparqlValue`](https://github.com/wazootech/sparql-engine/blob/main/src/sparql-engine-interface.ts)s. Plain
string literals carry no datatype (xsd:string is implicit); lang-tagged literals
carry `xml:lang` (+ `its:dir` for RDF 1.2 directional literals); RDF 1.2 triple
terms serialize as `type: "triple"`.

## Constructing the engine

```typescript
// src/wazoo-sparql-engine.ts
export interface WazooSparqlEngineOptions {
  store: rdfjs.Store; // required: any RDF/JS store
  createTransaction?: () => WazooSparqlTransaction; // optional: atomic updates
  reorderPatterns?: boolean; // default true: dynamic join ordering
  functions?: IriFunctionMap; // optional: custom IRI function registry
  compilePattern?: PatternCompiler; // default: JavaScript regular expressions
  estimator?: JoinCostEstimator; // default: the engine's own planner
}
```

`store` is the only required option. `reorderPatterns: false` preserves the
written order of BGP triple patterns. `createTransaction` upgrades updates from
direct `addQuad`/`removeQuad` calls to one atomic transaction per request.
`functions` registers custom IRI functions (SPARQL 1.1 §17.4.3.1); see
[Custom functions & operators](#4-custom-functions--operators). `compilePattern`
supplies the matcher behind `REGEX` and `REPLACE`, to choose the pattern syntax or
how long a match may take. `estimator`
replaces the join planner with one that asks it for costs (the default is the
engine's own planner); see [Join-cost estimator](#5-join-cost-estimator).

## Supported SPARQL surface

### Query forms

| Form                                                            | Notes                                                              | Entry point                      |
| --------------------------------------------------------------- | ------------------------------------------------------------------ | -------------------------------- |
| `SELECT` (incl. `DISTINCT`, `REDUCED`, `*`, `AS ?v` projection) | `REDUCED ≡ DISTINCT` by decision                                   | `SparqlEvaluator.evaluateSelect` |
| `ASK`                                                           | `bindings.length > 0`                                              | `evaluateAsk`                    |
| `CONSTRUCT`                                                     | template × solutions, fresh bnodes per solution, graph dedup       | `evaluateConstruct`              |
| `DESCRIBE` (`<iri>`, `?var`, `*`)                               | outgoing-arc description ([Comunica](https://comunica.dev/) shape) | `evaluateDescribe`               |

### Graph patterns (WHERE)

`bgp` (incl. reified `<< s p o >>` and annotations), `FILTER`, `BIND`, `VALUES`,
`OPTIONAL`, `MINUS`, `UNION`, `GRAPH <g>` / `GRAPH ?g`, nested `{ }` groups,
subqueries, `SERVICE` (unsupported: it raises an error, and `SILENT` keeps the input solutions). Property
paths: `^ / | ? * + !` (negated property sets).

### Expressions (FILTER / BIND / ORDER BY / HAVING / projection)

- **Comparisons** `= != < > <= >=`; **logical** `&& || !`; **arithmetic**
  `+ - * /` with XPath numeric promotion (integer stays exact via BigInt).
- **Term tests**: `bound`, `isIRI`/`isURI`, `isBLANK`, `isLITERAL`, `isNUMERIC`,
  `isTRIPLE`, `sameTerm`.
- **Strings**: `STR`, `STRLEN`, `UCASE`, `LCASE`, `CONCAT`, `SUBSTR`, `STRDT`,
  `STRLANG`, `REPLACE`, `REGEX`, `CONTAINS`, `STRSTARTS`, `STRENDS`,
  `STRBEFORE`, `STRAFTER`, `ENCODE_FOR_URI`, `LANG`, `LANGMATCHES`.
- **Misc**: `COALESCE`, `IF`, `IN`/`NOT IN`, `IRI`/`URI`, `TZ`, `BNODE`,
  `STRUUID`, `UUID`, `RAND`, `NOW`, `ABS`/`CEIL`/`FLOOR`/`ROUND`,
  `YEAR`/`MONTH`/`DAY`/`HOURS`/`MINUTES`/`SECONDS`/`TIMEZONE`,
  `MD5`/`SHA1`/`SHA256`/`SHA384`/`SHA512`, `DATATYPE`.
- **XSD constructors**: `xsd:integer`, `xsd:decimal`, `xsd:double`, `xsd:float`,
  `xsd:string`, `xsd:boolean`, `xsd:dateTime`.
- **RDF-star / RDF 1.2**: `TRIPLE`, `SUBJECT`, `PREDICATE`, `OBJECT`,
  triple-term expressions `<<( ?s ?p ?o )>>`, and `EXISTS` / `NOT EXISTS`
  (correlated, graph-scoped).
- **[SPARQL 1.2](https://www.w3.org/TR/sparql12-query/) direction functions**:
  `LANGDIR`, `STRLANGDIR`, `hasLang`, `hasLangDir`. `hasLang` is variadic — all
  three arities parse and evaluate: `hasLang(langString)`,
  `hasLang(langString, language)`, and
  `hasLang(simpleLiteral, language, direction)`. The binary/ternary forms are a
  **documented superset extension** (the published SPARQL 1.2 grammar defines
  only the unary form); arity-2 matches the language tag case-insensitively and
  arity-3 additionally matches the base direction (canonicalized to lowercase,
  consistent with `STRLANGDIR`).

Unsupported expression kinds (e.g. unknown `functionCall` IRIs) raise a clear
error rather than silently mis-evaluating.

### Aggregates (GROUP BY / HAVING)

`COUNT` (incl. `COUNT(*)`), `SUM`, `AVG`, `MIN`, `MAX`, `SAMPLE`, `GROUP_CONCAT`
(with `SEPARATOR`), each with `DISTINCT`. Semantics are pinned differentially
against Comunica: empty SUM/AVG/COUNT are `0`; SUM/AVG are unbound when any
bound argument is non-numeric; MIN/MAX use term ordering; decimal SUM is exact
(BigInt). See `src/evaluator/aggregate.ts`.

### Updates

`INSERT DATA`, `DELETE DATA`, `INSERT WHERE`, `DELETE WHERE`, `DELETE/INSERT`
(with `WITH`/`USING`/`GRAPH`), `LOAD` (incl. `INTO GRAPH`, http(s) + local file
sources), `CLEAR`/`DROP` (`DEFAULT`/`NAMED`/`ALL`/`GRAPH`), `CREATE`, `ADD`,
`COPY`, `MOVE` — all with `SILENT` where the grammar allows. `CREATE` succeeds
and changes nothing, because RDF/JS stores do not record empty graphs.

`GRAPH <g> { … }` has no solutions while `<g>` has no quads, whatever is inside
it. So an update that writes the first quads of a graph must not depend on
`GRAPH <g>` alone in its `WHERE`, and `CREATE GRAPH` first does not help. Put
`OPTIONAL` or `FILTER NOT EXISTS` outside `GRAPH`:

```sparql
# Wrong: writes nothing while :new has no quads.
DELETE { GRAPH :new { :a :p ?old } }
INSERT { GRAPH :new { :a :p 1 } }
WHERE  { GRAPH :new { OPTIONAL { :a :p ?old } } }

# Right: also writes the first quad of :new.
DELETE { GRAPH :new { :a :p ?old } }
INSERT { GRAPH :new { :a :p 1 } }
WHERE  { OPTIONAL { GRAPH :new { :a :p ?old } } }
```

Write `BIND` and `VALUES` outside `GRAPH <g>` too. For `COUNT(*)`, put `GRAPH`
inside the subquery, or it counts the default graph:

```sparql
# Binds ?n to 1 while <g> has no quads.
{ SELECT (COUNT(*) + 1 AS ?n) { GRAPH <g> { ?s ?p ?o } } }
```

RDF 1.2 allows a triple term only as an object. `INSERT DATA` throws if one is a
subject, and `INSERT WHERE` leaves such a triple out. A store may still hold one
from an earlier version: any `DELETE` removes it, but a `DELETE/INSERT` that would
delete it and leave out its replacement throws, and that operation changes
nothing. Without a transaction, the operations before it in the request stay
applied. The check looks at one solution at a time: if one solution deletes the
triple and another one leaves out the insert, the triple is lost without an error.

A reified triple stands for its reifier wherever it is written, so
`<< << :x :y :z ~ :r >> :q :w ~ :r2 >> .` stores `:r rdf:reifies <<( :x :y :z )>>`
and `:r2 rdf:reifies <<( :r :q :w )>>`. In a `DELETE` template, name every
reifier: one without a name, or a blank node, matches no stored reifier.

## Extensibility interfaces

### 1. Custom quad stores (the data boundary)

Any `rdfjs.Store` with `match()` is a valid read source. To support **updates**
without a transaction, the store must additionally expose `addQuad` /
`removeQuad` — the
[`QuadWriteStore`](https://github.com/wazootech/sparql-engine/blob/main/src/evaluator/update-evaluator.ts)
shape:

```typescript
// src/evaluator/update-evaluator.ts
export type QuadWriteStore = rdfjs.Store & {
  addQuad(item: rdfjs.Quad): unknown;
  removeQuad(item: rdfjs.Quad): unknown;
};
```

[`MemoryStore`](https://github.com/wazootech/sparql-engine/blob/main/src/store/memory-store.ts),
[`@wazootech/worlds-sqlite`](https://github.com/wazootech/worlds-sdk-ts/tree/main/packages/sqlite)'s `SqliteStore`,
and `@wazootech/worlds-cloudflare`'s `D1RdfjsStore` all satisfy it. If neither
`createTransaction` nor `addQuad`/`removeQuad` is available, updates throw a
clear error.

### 2. Durable transactions

Provide `createTransaction` to make updates atomic and durable:

```typescript
// src/wazoo-sparql-engine.ts
export interface WazooSparqlTransaction {
  add(quad: rdfjs.Quad): unknown; // buffer an insert
  delete(quad: rdfjs.Quad): unknown; // buffer a delete
  commit(): Promise<void>; // persist the patch atomically
  rollback(): void; // discard the patch
}
```

One transaction is created per update request; every operation's writes are
routed through it; `commit()` runs once; any error triggers `rollback()` and
rethrows. The transaction only buffers, so when a request has several operations
the engine reads the store with the earlier operations' changes applied on top
(`PendingChangesStore` in `src/store/pending-changes-store.ts`). On `commit()`,
the last `add` or `delete` of each quad must win. The reference implementation is
[`@wazootech/worlds-sqlite`](https://github.com/wazootech/worlds-sdk-ts/tree/main/packages/sqlite)'s
`SqliteStore.createTransaction()` (`BEGIN IMMEDIATE` … `COMMIT`, WAL journaling)
— see `docs/durable-transactions.md`. The same shape is compatible with
`@wazootech/worlds-sdk`'s `Transaction`, so existing durable backends pass their
transaction objects through unchanged.

### 3. Pattern-evaluation hook (EXISTS)

The expression layer is deliberately pure. `EXISTS`/`NOT EXISTS` evaluate
through an injected context:

```typescript
// src/evaluator/expression-evaluator.ts
export interface ExpressionEvaluationContext {
  evaluateExists?: (pattern: Pattern, solution: TermBinding) => boolean;
  evaluateNotExists?: (pattern: Pattern, solution: TermBinding) => boolean;
  baseIri?: string;
  bnodeMap?: Map<string, rdfjs.BlankNode>;
}
```

[`BgpEvaluator`](https://github.com/wazootech/sparql-engine/blob/main/src/evaluator/bgp-evaluator.ts)
binds these hooks at every expression call site (FILTER, BIND, ORDER BY, HAVING,
projection) with the current graph scope, so EXISTS works uniformly in every
expression position — nested `&&`, inside OPTIONAL, EXISTS-inside-EXISTS, and
subqueries inside EXISTS.

Every group of the pattern starts from the outer solution, as in the
[SPARQL 1.2 draft](https://www.w3.org/TR/sparql12-query/#sparqlAlgebraEval)
(§18.3.2.7 and §18.6.2). So a `FILTER` or `BIND` sees it at every depth: in a
nested group, a `UNION` branch, `OPTIONAL`, `MINUS` or `GRAPH`. What a sibling of
that group binds is not visible there. Four effects are worth knowing:

- Both sides of a `MINUS` hold the outer solution, so they share a variable
  whenever it binds one. `EXISTS { ?a :p ?b MINUS { ?c :q ?d } }` is then false
  once `:q` has a match
  ([w3c/sparql-query#441](https://github.com/w3c/sparql-query/issues/441) is open
  about this).
- A subquery sees only the outer variables it projects, in its `WHERE`, `SELECT`,
  `HAVING` and `ORDER BY`. This is our choice, and Oxigraph's: the draft shows it
  all of them
  ([w3c/sparql-query#475](https://github.com/w3c/sparql-query/issues/475)).
- A `BIND` onto a variable of the outer solution is undefined in the draft. Anywhere
  inside a `UNION` branch, `OPTIONAL`, the right side of `MINUS`, or a subquery that
  projects the variable, it sets a value that must match the outer term when the rows
  are joined. That holds in a nested group or a `GRAPH` there too. Outside those four,
  it changes nothing.
  So `MINUS { ?s :key ?n BIND(IRI(?n) AS ?x) }` excludes a computed `?x`.
- A `FILTER` runs as soon as its variables are bound, so one that calls a custom
  function that throws, or that is not registered, can fail a query whose pattern
  matches nothing.

The hooks evaluate against a **per-call snapshot**: `prepareExistsIndex()`
returns `Promise<ExistsSnapshot>` (an internal `quads` +
[`QuadIndex`](https://github.com/wazootech/sparql-engine/blob/main/src/quad-store.ts)
record of what the group's EXISTS patterns can match), and the private context
builders
— `scopedExistsContext(store, snapshot)`, `pipelineExistsContext(snapshot)` —
capture it once so a concurrent `execute()`'s cache rebuild is never observable
mid-evaluation (issue
[#72](https://github.com/wazootech/sparql-engine/issues/72)).

### 4. Custom functions & operatorsCustom IRI functions are registered through `WazooSparqlEngineOptions.functions`:

a map from function IRI to evaluator, injected like Comunica's function factory.
An `IriFunction` receives the function's evaluated arguments (`undefined` for
unbound variables and runtime type errors) and returns a result term, or
`undefined` to signal a type error — the same contract as the builtin surface:
FILTER drops the row, ORDER BY sorts it lowest. Registered functions win over
the builtin XSD-constructor mapping; unregistered IRIs keep raising
`Unsupported SPARQL expression: functionCall <iri>`.

```typescript
export type IriFunction = (
  args: ReadonlyArray<rdfjs.Term | undefined>,
) => rdfjs.Term | undefined;

export type IriFunctionMap = Readonly<Record<string, IriFunction>>;

const engine = new WazooSparqlEngine({
  store,
  functions: {
    "http://example.org/startsWithA": (args) => {
      const name = args[0];
      if (name === undefined || name.termType !== "Literal") return undefined;
      return literal(
        String(name.value.startsWith("a")),
        namedNode("http://www.w3.org/2001/XMLSchema#boolean"),
      );
    },
  },
});
```

The rest of the expression surface (operators, XSD constructors, aggregates,
update operation types) lives in `ExpressionEvaluator.evaluateOperation()` /
`evaluateFunctionCall()` (`src/evaluator/expression-evaluator.ts`) and
[`aggregateValue`](https://github.com/wazootech/sparql-engine/blob/main/src/evaluator/aggregate.ts)
/ `applyOperation` (`src/evaluator/apply-operation.ts`).

### 5. Join-cost estimator

By default the engine plans joins from the values it has read (see
[Stage 3](./02-architecture.md)). With a custom estimator,
`evaluateWithReordering` picks the next pattern to join by estimated cost instead.
That cost comes from an injectable `JoinCostEstimator` (`src/planner/join-cost-estimator.ts`):

```typescript
export interface JoinCostEstimator {
  estimateJoinCost(
    entry: ScanEntry,
    bindings: TermBinding[],
    stats?: PatternStats,
  ): number;
}
```

`BaselineJoinCostEstimator` is the default, and selects the engine's own planner.
Its formula is there for estimators that build on it: no
bound pattern variable costs `bindings.length × candidates.length`; a bound
pattern variable costs `bindings.length × average bucket size`
(`candidates.length ÷ distinct values`, bounded below by 1), using the bound
variable with the fewest distinct values. Swap it via
`WazooSparqlEngineOptions.estimator`.

**Contract:** the estimator receives the pattern's `ScanEntry` (whose
`candidates` array holds the pattern's true store cardinality from the up-front
scan), the current bindings, and the pattern's optional `PatternStats` — and
nothing else: no store access. It must be pure and deterministic. Crucially, the
estimate affects **only join order, never results** (SPARQL 1.1 §18.2.2: joins
commute, so every order yields the same solution multiset); the W3C differential
gate is the guard.

### 5a. Statistics source

A custom estimator gets per-pattern statistics (planner piece 2, issue #129) from `PatternStatistics`
(`src/planner/pattern-statistics.ts`), the per-query statistics source:

```typescript
export interface PatternStats {
  candidates: number;
  distinctByVar: Partial<Record<string, number>>;
}

export class PatternStatistics {
  constructor(store: rdfjs.Source<rdfjs.Quad>);
  statsFor(storeView, entry: ScanEntry): Promise<PatternStats>;
}
```

`PatternStatistics` is created once per query evaluation and threaded through
every group, so statistics are computed once per query — keyed by pattern
signature — never re-derived inside the greedy per-step loop. It resolves each
pattern's stats in this order:

1. **Store hook** — a store exposing `estimateStats(pattern)` (mirroring the
   `countQuads` capability, decision #12) supplies its own numbers; the engine
   uses them when present. `GraphScopedStore` forwards the hook like it forwards
   `version`.
2. **Scoped fallback** — named-graph scopes (GRAPH) always derive from the
   pattern's own scoped candidate scan; the hook cannot see the scope, and the
   scoped candidates are exact for that graph.
3. **Bounded fallback** — otherwise the same shape is derived from the pattern's
   already-scanned candidates: exact cardinality plus a distinct-value pass
   capped at `DISTINCT_SAMPLE_CAP` candidates (exact below the cap, a
   deterministic evenly-spaced sample above it), so large stores never pay an
   unbounded counting pass. On identical data the fallback agrees exactly with a
   hook answering the same numbers.

Because stats only ever influence join **order** — never results — a store
providing `estimateStats` (or not) is fully transparent to query output.

## How a store is read for joins

By default, a block of patterns makes one `match()` for each pattern, with its
constants, and joins the results in memory. A store can offer to look up terms with
an optional method (`MatchAnyHook` in `src/store/match-any-hook.ts`):

```ts
matchAny?(
  subjects: Term[] | null,
  predicate: Term | null,
  objects: Term[] | null,
  graph: Term | null,
): Stream<Quad> | null;
```

It is `match()` with a list of subjects and of objects, where `null` stands for any.
The engine uses it for a pattern with 1,000 quads or more, once other patterns, or the
solutions before an `OPTIONAL`, `UNION` or nested group, leave at most 5,000 terms for
its subject or object.

- **What it gets:** each term once, never an empty list or a literal as a subject.
  At most one list has several terms.
- **What it returns:** every quad that matches, once. It may add quads that don't
  match, or are in another graph, since the engine checks each.
- **`null`:** the store would rather have the whole pattern read with `match()`.
- **`pause()` and `resume()`:** to learn whether a pattern is long, the engine pauses
  its stream at 1,000 quads, and may resume it later. A store that reads in pages
  should ask for no further page while it is paused. The engine closes a stream
  without these methods, and reads the pattern again if it needs all of it.
- **`destroy()`:** the engine closes every stream that it doesn't read to its end. A
  store should then stop reading.
- **At the same time:** the engine opens several streams together, and does not
  wait for one before it asks for the next.

A database should answer in a few queries, not in one for each term. The method
changes what is read, not the results. `MemoryStore` needs none, as the engine looks
terms up in its indexes directly. The native build does not look for the method.

## How a store is read for EXISTS

`EXISTS` and `NOT EXISTS` make one `match()` for each pattern inside them, with
its constants. That is cheap only if the store finds a subject or an object by
index. A store can say that it does not with an optional method
(`ReadsNarrowlyHook` in `src/store/reads-narrowly-hook.ts`):

```ts
readsNarrowly?(): Promise<boolean>;
```

- **`true`, or no method:** one `match()` per pattern, as above.
- **`false`:** one `match()` of the whole dataset for all `EXISTS` of the
  request, even if they name every term.
- **A rejection, a throw or any other value** counts as `false`, since one full
  read is the cost with a known limit. The engine does not report the error, so
  the store must log it.

The answer does not change the results, with one exception: in a request with
`maxRows`, everything read counts towards its byte and work limits. On a large
dataset, the full read for `false` can exceed them where narrow reads would not,
and the request then fails.

The engine asks only when an `EXISTS` has something left to read, and first. It
asks at most once per query, and once per operation of an update. For a store
with a `version` it keeps the answer, like the reads, until the version changes.
An update of several operations reads the store through `PendingChangesStore`,
which passes the answer on but has no `version`: with `false`, each operation
with such an `EXISTS` makes its own full read.

Evaluation waits for the answer, so the method must settle and should cost far
less than a read; a store can remember its own answer. A timeout or an abort still
ends the request at once for the caller. The evaluation behind it stops when the
answer arrives, without reading more. The engine remembers only answers that
arrived, so one that never does cannot block later requests. `MemoryStore` has no such method, and `FROM`
reads its graphs into one first, so it does not ask either. The native build does
not look for it.

## Term utilities (exported from `src/mod.ts`)

The engine also exports its term algebra for consumers that need RDF/JS term
handling or differential testing:

| Export                                                                                                                                                                                                                                                                                                                                                                                                     | File                       | Purpose                                                                                                          |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| [`DataFactory`](https://github.com/wazootech/sparql-engine/blob/main/src/term/rdfjs-data-factory.ts), [`dataFactory`](https://github.com/wazootech/sparql-engine/blob/main/src/term/rdfjs-data-factory.ts)                                                                                                                                                                                                 | `src/term/data-factory.ts` | zero-dependency RDF/JS factory (namedNode, blankNode, literal, variable, defaultGraph, quad, fromTerm, fromQuad) |
| [`termKey`](https://github.com/wazootech/sparql-engine/blob/main/src/term/identity.ts)                                                                                                                                                                                                                                                                                                                     | `src/term/identity.ts`     | sound RDF-term hash key                                                                                          |
| [`sameRdfTerm`](https://github.com/wazootech/sparql-engine/blob/main/src/term/identity.ts)                                                                                                                                                                                                                                                                                                                 | `src/term/identity.ts`     | structural term equality (incl. triple terms)                                                                    |
| [`sparqlTermToRdfTerm`](https://github.com/wazootech/sparql-engine/blob/main/src/term/convert.ts) / [`rdfTermToSparqlValue`](https://github.com/wazootech/sparql-engine/blob/main/src/term/convert.ts)                                                                                                                                                                                                     | `src/term/convert.ts`      | AST ⇄ RDF/JS ⇄ wire conversion                                                                                   |
| [`canonicalizeRdfTerm`](https://github.com/wazootech/sparql-engine/blob/main/src/term/canonical.ts) / [`canonicalizeSparqlValue`](https://github.com/wazootech/sparql-engine/blob/main/src/term/canonical.ts) / [`CanonicalTerm`](https://github.com/wazootech/sparql-engine/blob/main/src/term/canonical.ts)                                                                                              | `src/term/canonical.ts`    | serialization-stable projection for cross-engine parity                                                          |
| [`numericValue`](https://github.com/wazootech/sparql-engine/blob/main/src/term/numeric.ts), [`compareNumericValues`](https://github.com/wazootech/sparql-engine/blob/main/src/term/numeric.ts), [`formatNumber`](https://github.com/wazootech/sparql-engine/blob/main/src/term/numeric-format.ts), [`NUMERIC_DATATYPES`](https://github.com/wazootech/sparql-engine/blob/main/src/term/numeric.ts), `XSD*` | `src/term/numeric.ts`      | numeric value semantics                                                                                          |
| [`compareRdfTerms`](https://github.com/wazootech/sparql-engine/blob/main/src/term/ordering.ts)                                                                                                                                                                                                                                                                                                             | `src/term/ordering.ts`     | SPARQL §12.4 term ordering (ORDER BY, MIN/MAX)                                                                   |

## Public export inventory (from the exports of `src/mod.ts`)

Types:
`QueryPlan`, `PlannedPattern`, `PlanWarning`, `QueryWork` (`src/planner/query-plan.ts`),
[`SparqlEngineInterface`](https://github.com/wazootech/sparql-engine/blob/main/src/sparql-engine-interface.ts),
[`SparqlRequest`](https://github.com/wazootech/sparql-engine/blob/main/src/sparql-engine-interface.ts),
[`SparqlResponse`](https://github.com/wazootech/sparql-engine/blob/main/src/sparql-engine-interface.ts),
[`SparqlSelectResults`](https://github.com/wazootech/sparql-engine/blob/main/src/sparql-engine-interface.ts),
[`SparqlAskResults`](https://github.com/wazootech/sparql-engine/blob/main/src/sparql-engine-interface.ts),
[`SparqlConstructResults`](https://github.com/wazootech/sparql-engine/blob/main/src/sparql-engine-interface.ts),
[`SparqlValue`](https://github.com/wazootech/sparql-engine/blob/main/src/sparql-engine-interface.ts),
[`SparqlBinding`](https://github.com/wazootech/sparql-engine/blob/main/src/sparql-engine-interface.ts),
[`WazooSparqlEngineOptions`](https://github.com/wazootech/sparql-engine/blob/main/src/wazoo-sparql-engine.ts),
[`WazooSparqlTransaction`](https://github.com/wazootech/sparql-engine/blob/main/src/wazoo-sparql-engine.ts),
[`IriFunction`](https://github.com/wazootech/sparql-engine/blob/main/src/evaluator/expression-evaluator.ts),
[`IriFunctionMap`](https://github.com/wazootech/sparql-engine/blob/main/src/evaluator/expression-evaluator.ts),
[`JoinCostEstimator`](https://github.com/wazootech/sparql-engine/blob/main/src/planner/join-cost-estimator.ts),
[`PatternStats`](https://github.com/wazootech/sparql-engine/blob/main/src/planner/pattern-stats-types.ts),
[`StoreStatisticsHook`](https://github.com/wazootech/sparql-engine/blob/main/src/planner/pattern-stats-types.ts), `MatchAnyHook`, `ReadsNarrowlyHook`, [`EstimatedJoinState`](https://github.com/wazootech/sparql-engine/blob/main/src/planner/join-order-search.ts),
[`CanonicalTerm`](https://github.com/wazootech/sparql-engine/blob/main/src/term/canonical.ts),
[`TurtleFormat`](https://github.com/wazootech/sparql-engine/blob/main/src/serialize/turtle-writer.ts),
[`TurtleWriterOptions`](https://github.com/wazootech/sparql-engine/blob/main/src/serialize/turtle-writer.ts).

Values/classes:
[`WazooSparqlEngine`](https://github.com/wazootech/sparql-engine/blob/main/src/wazoo-sparql-engine.ts),
[`SparqlSyntaxError`](https://github.com/wazootech/sparql-engine/blob/main/src/parser/syntax-error.ts),
[`BaselineJoinCostEstimator`](https://github.com/wazootech/sparql-engine/blob/main/src/planner/join-cost-estimator.ts), `PatternStatistics`,
[`DISTINCT_SAMPLE_CAP`](https://github.com/wazootech/sparql-engine/blob/main/src/planner/pattern-stats-types.ts), `searchBestJoinOrder`,
[`DP_MAX_PATTERNS`](https://github.com/wazootech/sparql-engine/blob/main/src/planner/join-order-search.ts),
[`MemoryStore`](https://github.com/wazootech/sparql-engine/blob/main/src/store/memory-store.ts),
[`MemoryStream`](https://github.com/wazootech/sparql-engine/blob/main/src/store/quad-stream.ts),
[`DataFactory`](https://github.com/wazootech/sparql-engine/blob/main/src/term/rdfjs-data-factory.ts),
[`dataFactory`](https://github.com/wazootech/sparql-engine/blob/main/src/term/rdfjs-data-factory.ts),
[`canonicalizeRdfTerm`](https://github.com/wazootech/sparql-engine/blob/main/src/term/canonical.ts),
[`canonicalizeSparqlValue`](https://github.com/wazootech/sparql-engine/blob/main/src/term/canonical.ts),
[`compareNumericValues`](https://github.com/wazootech/sparql-engine/blob/main/src/term/numeric.ts),
[`compareRdfTerms`](https://github.com/wazootech/sparql-engine/blob/main/src/term/ordering.ts),
[`formatNumber`](https://github.com/wazootech/sparql-engine/blob/main/src/term/numeric-format.ts),
[`NUMERIC_DATATYPES`](https://github.com/wazootech/sparql-engine/blob/main/src/term/numeric.ts),
[`numericValue`](https://github.com/wazootech/sparql-engine/blob/main/src/term/numeric.ts),
[`rdfTermToSparqlValue`](https://github.com/wazootech/sparql-engine/blob/main/src/term/convert.ts),
[`sameRdfTerm`](https://github.com/wazootech/sparql-engine/blob/main/src/term/identity.ts),
`SparqlLimitError`,
`SparqlLimitKind`,
[`sparqlTermToRdfTerm`](https://github.com/wazootech/sparql-engine/blob/main/src/term/convert.ts),
[`serializeJsonResults`](https://github.com/wazootech/sparql-engine/blob/main/src/serialize/json-results.ts),
[`serializeXmlResults`](https://github.com/wazootech/sparql-engine/blob/main/src/serialize/xml-results.ts),
[`serializeTurtle`](https://github.com/wazootech/sparql-engine/blob/main/src/serialize/turtle-writer.ts)
(the writers are also re-exported from the `./serialize` subpath entrypoint),
[`termKey`](https://github.com/wazootech/sparql-engine/blob/main/src/term/identity.ts),
[`XSD`](https://github.com/wazootech/sparql-engine/blob/main/src/term/numeric.ts),
[`XSD_BOOLEAN`](https://github.com/wazootech/sparql-engine/blob/main/src/term/numeric.ts),
[`XSD_DECIMAL`](https://github.com/wazootech/sparql-engine/blob/main/src/term/numeric.ts),
[`XSD_DOUBLE`](https://github.com/wazootech/sparql-engine/blob/main/src/term/numeric.ts),
[`XSD_FLOAT`](https://github.com/wazootech/sparql-engine/blob/main/src/term/numeric.ts),
[`XSD_INTEGER`](https://github.com/wazootech/sparql-engine/blob/main/src/term/numeric.ts),
[`XSD_STRING`](https://github.com/wazootech/sparql-engine/blob/main/src/term/numeric.ts).

Not exported from the root entrypoint (deep-import or subpath only):
[`SparqlParser`](https://github.com/wazootech/sparql-engine/blob/main/src/parser/sparql-parser.ts),
the AST types (`src/parser/ast.ts`), and the evaluator internals — all reachable
from source but outside the public surface, keeping the published package's
runtime dependency graph empty. The durable `node:sqlite` store that used to
ship behind a `./sqlite` subpath moved to
[`@wazootech/worlds-sqlite`](https://github.com/wazootech/worlds-sdk-ts/tree/main/packages/sqlite) (2026-08-17) — no
engine entrypoint pulls `node:sqlite` anymore.
