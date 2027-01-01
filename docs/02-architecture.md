---
title: System Architecture & Query Pipeline
layout: default
---

# System Architecture & Query Pipeline

This page traces a SPARQL query end-to-end: string → AST → algebra →
optimization → evaluation → result set, with the concrete files and methods that
implement each stage, the memory model, and how the engine binds to storage
backends.

## The pipeline at a glance

```
SPARQL string (request.query)
  │
                  ▼
┌────────────────────────────────────────────────────────────────────┐
│ WazooSparqlEngine.execute()   src/wazoo-sparql-engine.ts            │
│   raw = request.query                                              │
│   ast  = parser.parse(raw)                                         │
│   update? → UpdateEvaluator.executeUpdate(ast)   → {kind:"void"}   │
│   query?  → SparqlEvaluator.evaluateQuery(ast)  → typed result     │
└─────────────────┬──────────────────────────────────────────────────┘
                  ▼
┌────────────────────────────────────────────────────────────────────┐
│ SparqlParser.parse()  src/parser/sparql-parser.ts                 │
│   vendored sparqljs 3.7.4 jison grammar + SPARQL 1.2 patches       │
│   (src/parser/sparql.jison → generated src/parser/parser.ts)       │
│   produces the sparqljs-compatible AST (src/parser/ast.ts)         │
└─────────────────┬──────────────────────────────────────────────────┘
                  ▼
┌────────────────────────────────────────────────────────────────────┐
│ SparqlEvaluator.evaluateQuery()  src/evaluator/sparql-evaluator.ts │
│   SELECT → evaluateSelect → evaluateSelectTermBindings             │
│   ASK    → evaluateAsk        (bindings.length > 0)                │
│   CONSTRUCT → evaluateConstruct (template × bindings)              │
│   DESCRIBE  → evaluateDescribe (outgoing arcs of resources)        │
└─────────────────┬──────────────────────────────────────────────────┘
                  ▼
┌────────────────────────────────────────────────────────────────────┐
│ BgpEvaluator.evaluateBgp()  src/evaluator/bgp-evaluator.ts         │
│   resolve EXISTS snapshot  (when EXISTS/NOT EXISTS present)        │
│   evaluateGroup(): walk patterns, thread solution bindings         │
│     bgp      → joinBgp()   → scanEntry / joinTriplePattern         │
│     path     → scanPathEntry / joinPathPattern                     │
│     filter   → ExpressionEvaluator.filterPasses()                  │
│     optional → leftJoin()  (FILTERs hoisted as join filters)       │
│     minus    → minus()     (shared-variable anti-join)             │
│     union    → innerJoin() with branch results                     │
│     graph    → GraphScopedStore view, recursive group eval         │
│     bind     → Extend (per-solution expression extend)             │
│     values   → innerJoin() with the data block                     │
│     query    → selectBindings(), innerJoin() the results           │
└─────────────────┬──────────────────────────────────────────────────┘
                  ▼
┌────────────────────────────────────────────────────────────────────┐
│ applySelectPipeline()  src/evaluator/select-pipeline.ts            │
│   GROUP BY/aggregates → HAVING → VALUES join → ORDER BY →          │
│   projection → DISTINCT/REDUCED → OFFSET → LIMIT                   │
└─────────────────┬──────────────────────────────────────────────────┘
                  ▼
┌────────────────────────────────────────────────────────────────────┐
│ rdfTermToSparqlValue()  src/term/convert.ts                      │
│   TermBinding (RDF/JS terms) → SparqlValue wire format             │
│   (uri / bnode / literal / triple)                                 │
└─────────────────┬──────────────────────────────────────────────────┘
                  ▼
  SparqlResponse  {kind:"select"|"ask"|"construct"|"void"}
```

## Stage 1 — Parse (string → AST)

`WazooSparqlEngine.execute()` (`src/wazoo-sparql-engine.ts`) calls
`SparqlParser.parse()` (`src/parser/sparql-parser.ts`), which wraps
[`Parser`](https://github.com/wazootech/sparql-engine/blob/main/src/parser/mod.ts)
(`src/parser/mod.ts`) over the **generated** jison parser
(`src/parser/parser.ts`, generated from `src/parser/sparql.jison`).

The grammar is sparqljs 3.7.4's, vendored and patched in-repo with the SPARQL
1.2 surface: the four direction functions (`LANGDIR`, `STRLANGDIR`, `hasLang`,
`hasLangDir` — `hasLang` also accepts 2–3 args as a documented superset
extension) and RDF 1.2 triple-term/reifier/annotation syntax (`<<( s p o )>>`,
`<< s p o ~ r >>`, `{| ... |}`). Details and the exact lexer patch are in
`src/parser/README.md`.

`src/parser/ast.ts` exports the term, expression, pattern, query and update types.
The AST is **sparqljs-shaped**, so the parser is a drop-in
replacement for the `sparqljs` export.
[`SparqlQuery`](https://github.com/wazootech/sparql-engine/blob/main/src/parser/ast.ts)
is a union of
[`Query`](https://github.com/wazootech/sparql-engine/blob/main/src/parser/ast.ts)
(SELECT/ASK/CONSTRUCT/DESCRIBE) and
[`UpdateQuery`](https://github.com/wazootech/sparql-engine/blob/main/src/parser/ast.ts).

Example — parsing a query in one line:

```bash
bun -e '
import { SparqlParser } from "./src/parser/sparql-parser.ts";
const ast = new SparqlParser().parse(
  "SELECT ?name WHERE { ?s <https://xmlns.com/foaf/0.1/name> ?name FILTER(?name != \"\") }"
);
console.log(JSON.stringify(ast, null, 2));
'
```

```json
{
  "queryType": "SELECT",
  "variables": [{ "value": "name", "termType": "Variable" }],
  "where": [
    {
      "type": "bgp",
      "triples": [
        {
          "subject": { "value": "s", "termType": "Variable" },
          "predicate": {
            "value": "https://xmlns.com/foaf/0.1/name",
            "termType": "NamedNode"
          },
          "object": { "value": "name", "termType": "Variable" }
        }
      ]
    },
    {
      "type": "filter",
      "expression": {
        "type": "operation",
        "operator": "!=",
        "args": [
          { "value": "name", "termType": "Variable" },
          {
            "value": "",
            "termType": "Literal",
            "language": "",
            "direction": "",
            "datatype": {
              "value": "http://www.w3.org/2001/XMLSchema#string",
              "termType": "NamedNode"
            }
          }
        ]
      }
    }
  ],
  "type": "query",
  "prefixes": {}
}
```

## Stage 2 — Algebra (AST → pattern evaluation)

There is no separate algebra IR: the sparqljs AST **is** the algebra, and the
translation to [SPARQL 1.1](https://www.w3.org/TR/sparql11-query/) algebra
operators happens inside `evaluatePattern()`
(`src/evaluator/evaluate-pattern.ts`). The code comments cite the spec section for
each mapping:

| AST pattern (`type`) | Algebra operator (SPARQL 1.1 §18.2)                                                                                         | Code                                                                                                                                                                                                                      |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bgp`                | Join over triple patterns (hash join)                                                                                       | [`joinTriplePattern`](https://github.com/wazootech/sparql-engine/blob/main/src/evaluator/join.ts), `src/evaluator/join.ts`                                                                                                |
| `filter`             | Filter                                                                                                                      | `ExpressionEvaluator.filterPasses()`                                                                                                                                                                                      |
| `bind`               | Extend(P, var, expr) — §18.2.2.2                                                                                            | `evaluatePattern` `"bind"` case                                                                                                                                                                                           |
| `values`             | Join(P, Values(...)) — multiset natural join                                                                                | [`innerJoin`](https://github.com/wazootech/sparql-engine/blob/main/src/evaluator/join.ts)                                                                                                                                 |
| `optional`           | LeftJoin(P1, P2, F) — FILTERs hoisted to the join                                                                           | [`leftJoin`](https://github.com/wazootech/sparql-engine/blob/main/src/evaluator/join.ts), `src/evaluator/join.ts`                                                                                                         |
| `minus`              | Minus — §18.2.2.9, shared-variable anti-join                                                                                | [`minus`](https://github.com/wazootech/sparql-engine/blob/main/src/evaluator/join.ts), `src/evaluator/join.ts`                                                                                                            |
| `union`              | Join(P, Union(Q1, Q2))                                                                                                      | [`innerJoin`](https://github.com/wazootech/sparql-engine/blob/main/src/evaluator/join.ts) over branch results                                                                                                             |
| `graph`              | Graph-scoped evaluation over a [`GraphScopedStore`](https://github.com/wazootech/sparql-engine/blob/main/src/quad-store.ts) | `src/quad-store.ts`                                                                                                                                                                                                       |
| `query` (subquery)   | Evaluated first, then joined — §18.2.4                                                                                      | [`selectBindings`](https://github.com/wazootech/sparql-engine/blob/main/src/evaluator/select-bindings.ts) in the active graph + [`innerJoin`](https://github.com/wazootech/sparql-engine/blob/main/src/evaluator/join.ts) |
| `service`            | Unsupported: raises an error (SILENT keeps the input solutions)                                                             | `"service"` case                                                                                                                                                                                                          |
| `group`              | Nested group → Join with the outer solutions                                                                                | recursive `evaluateGroup`                                                                                                                                                                                                 |

### The SELECT pipeline as algebra

The post-WHERE stages live in one synchronous function,
[`applySelectPipeline()`](https://github.com/wazootech/sparql-engine/blob/main/src/evaluator/select-pipeline.ts)
(`src/evaluator/select-pipeline.ts`), which is shared verbatim by the async main
path and the synchronous EXISTS subquery path:

```
raw bindings
  → Join(P, Values)          (query.values)
  → Group / Aggregate        (GROUP BY + COUNT/SUM/AVG/MIN/MAX/SAMPLE/GROUP_CONCAT)
  → Having                   (filter groups by EBV with aggregate resolution)
  → OrderBy                  (compareRdfTerms, stable sort)
  → Project                  (vars + AS ?v expressions, BNODE cache per solution)
  → Distinct / Reduced       (REDUCED ≡ DISTINCT by decision)
  → Slice                    (OFFSET, LIMIT)
```

## Stage 3 — Optimize (join ordering)

Pattern reordering is **on by default** (`reorderPatterns: true`) and is the
engine's optimizer. It is a _dynamic_ planner that works from the data it has read
and plans again after each join, not a static rewrite:

1. `joinBgp()` (`join-bgp.ts`) expands reified patterns and, when the block
   has more than one pattern and no property paths, calls
   `evaluateWithReordering()`.
2. `evaluateWithReordering()` (`evaluate-with-reordering.ts`) scans **every** pattern exactly once up front via
   [`scanEntry()`](https://github.com/wazootech/sparql-engine/blob/main/src/evaluator/join.ts)
   — so the planner uses the pattern's _true_ store cardinality
   (`entry.candidates.length`), never a heuristic estimate. The exception is a
   block with a long pattern in a store that can look up terms: see
   [Lookups for long patterns](#lookups-for-long-patterns).
3. `joinInBestOrder()` (`join-in-best-order.ts`) splits the patterns into groups
   that share no variable (`src/planner/pattern-groups.ts`), as their rows multiply
   in any order. Each group is joined apart (`group-join.ts`). The group with the
   fewest rows built after its next join goes on, and one without rows ends the join. The groups are combined
   at the end.
4. `JoinSizes` (`src/planner/join-sizes.ts`) estimates the rows of a join from how
   often each value occurs in each pattern. For one shared variable that is exact,
   also when a few values have most of the quads. Several variables count as
   independent. The counts come from the index that the join probes
   (`src/quad-index.ts`).
5. `nextJoins()` (`src/planner/plan-joins.ts`) first takes connected patterns that
   add no rows. Otherwise it searches orders for the next eight joins, and keeps the
   16 best sets of patterns at each length. After each join the rest is planned again
   from the real rows, as no estimate can see how variables depend on each other.
   `explain` without `analyze` joins nothing, so it shows the order that the
   estimates alone give.
6. An injected custom `JoinCostEstimator` (`WazooSparqlEngineOptions.estimator`)
   is asked for the cost of each next join instead (`nextPattern`,
   `src/evaluator/next-pattern.ts`). It gets each pattern's `PatternStatistics`
   (`src/planner/pattern-statistics.ts`), from the store's `estimateStats(pattern)`
   if it has one, or else from the pattern's quads.

The estimate affects only join order, never results (SPARQL §18.2.2 — joins
commute), so both an estimator swap and the search are guarded by the W3C
differential gate.

### Worked example: the `reorder-chain` benchmark

The `chainQuery` in `bench/engine_bench.ts` is a three-pattern chain written in
worst-case order for a naive planner. Each pattern has exactly one constant (the
predicate), so a constant-count heuristic would keep the written order:

```sparql
SELECT ?s ?grand ?n WHERE {
  ?s     <http://xmlns.com/foaf/0.1/knows> ?friend .  -- P1: binds ?s, ?friend
  ?grand <http://xmlns.com/foaf/0.1/name>  ?n .       -- P2: binds ?grand, ?n
  ?friend <http://xmlns.com/foaf/0.1/knows> ?grand .  -- P3: binds ?friend, ?grand
}
```

On the 400-person ring dataset, every scan yields 400 candidates and the initial
bindings are empty, so all patterns tie and both plans start with P1. The choice happens at
step 2:

| Step | Written order (P1 → P2 → P3)                        | Reordered (P1 → P3 → P2)                           |
| ---- | --------------------------------------------------- | -------------------------------------------------- |
| 1    | scan P1 → 400 bindings                              | scan P1 → 400 bindings                             |
| 2    | P2: `?grand`/`?n` unbound → 400 × 400 = **160,000** | P3: `?friend` bound (400 distinct) → 400 × 1 = 400 |
| 3    | P3: `?friend` bound → 400 × 1 = 400                 | P2: `?grand` bound (400 distinct) → 400 × 1 = 400  |
| work | ≈ 160,800 quad iterations                           | ≈ 1,200 quad iterations                            |

At step 2 the written order joins the `name` pattern, where neither variable is
bound yet, so every one of the 400 bindings must iterate all 400 `name`
candidates — a 400×400 intermediate. The planner instead picks the `knows`
pattern whose `?friend` variable **is** bound in the incoming solutions: each of
the 400 values occurs once there, so the join gives 400 rows. The 400×400 intermediate never materializes; total work
drops from ~160,800 to ~1,200 quad iterations — the reordering win the
`reorder-chain` benchmark group measures. Setting `reorderPatterns: false` in
[`WazooSparqlEngineOptions`](https://github.com/wazootech/sparql-engine/blob/main/src/wazoo-sparql-engine.ts)
preserves written order exactly.

### Lookups for long patterns

A join that needs a few facts should not read every fact that a pattern matches.
`MemoryStore` can look up terms, and so can a store with the optional
[`matchAny()`](03-api-contracts.md#how-a-store-is-read-for-joins). For those:

1. `startPatterns()` (`pattern-start.ts`) reads each pattern of the block up to
   `LONG_PATTERN` quads, all at the same time. If all end before that, the steps
   above join them. A longer read pauses there.
1. `KnownTerms` (`known-terms.ts`) keeps the terms that each variable can still
   have. Each pattern that was read rules some out. This builds no solutions, so it
   can't multiply them.
1. `readWithLookups()` (`read-with-lookups.ts`) then reads the rest. For each long
   pattern it either looks up the quads with a known term as subject or object, or
   lets the paused read go on by a page. It ends when every pattern is read, or one
   has nothing left.
1. The steps above join the whole block, with only the quads that were read.

Which read comes next depends on the store:

- **A `MemoryStore`** knows the size of each read, so `nextMemoryRead()`
  (`next-read.ts`) takes the cheapest one, one after the other.
- **Other stores** take a while to answer, so `readsTogether()`
  (`reads-together.ts`) starts all reads that no other can make much shorter. The
  quads that a pattern gave so far show how many a lookup would read again. If that
  is half or more, the pattern is read on. `RunningReads` (`running-reads.ts`) keeps
  the open reads, and the join plans again after each page of any of them. So no
  read waits for one that it doesn't need. A pattern that could get terms from a
  lookup waits for two pages at most, and then reads on whatever is running. A lookup
  has no more terms than quads were read of the pattern, as a database can take a
  request for each page of terms.

`PatternSource` (`pattern-source.ts`) reads for all patterns with the same constants.
It never asks for a term twice at the same position, and never starts a paused read
again. So a join never reads more than three times the quads of its patterns: once
by subject, once by object, and once in full. A stream without `pause()` is closed
instead, which can add its first 1,000 quads for each pattern.

`OPTIONAL`, `UNION` and nested groups are evaluated on their own and joined with the
solutions before them afterwards. `SolutionTerms` (`solution-terms.ts`) has the terms
of those solutions, and `KnownTerms` starts from them. A quad with another term would
give a row that the later join drops, so leaving it out changes nothing. Three limits:

- A nested `OPTIONAL` keeps its left row when nothing matches, so a quad left out
  would give a row that must not be there. It gets only the terms of its own left side.
- A variable with more than 5,000 terms (`MAX_LOOKUP_TERMS`) counts as one that can
  have any, also for a `MemoryStore`. Else each `OPTIONAL` after many solutions would
  list them all for nothing.
- Patterns inside `MINUS`, `GRAPH` or a subquery get no terms from outside.

The rows are the same, but can come in another order. `explain()` without
`analyze`, a custom `JoinCostEstimator`, `reorderPatterns: false`, property paths and
the `WHERE` of an update of several operations still read every pattern in full.

The reads are not one point in time, not even of a `MemoryStore`. An update that runs
at the same time can show in one pattern and not in another. See the note on `EXISTS`
in [Stage 4](#stage-4--execute-storage-scans--joins).

## Stage 4 — Execute (storage scans & joins)

### Store binding

The engine never owns data. It binds to any `rdfjs.Source` / `rdfjs.Store`:

- `src/store/memory-store.ts` —
  [`MemoryStore`](https://github.com/wazootech/sparql-engine/blob/main/src/store/memory-store.ts), the
  default in-memory store (a `Map` keyed by a four-position `quadKey`), plus
  [`MemoryStream`](https://github.com/wazootech/sparql-engine/blob/main/src/store/quad-stream.ts), a
  zero-dependency RDF/JS `Stream` implementation (flow + pull modes).
- The durable `node:sqlite` store moved to
  [`@wazootech/worlds-sqlite`](https://github.com/wazootech/worlds-sdk-ts/tree/main/packages/sqlite) (2026-08-17) —
  its `SqliteStore` wires to the engine via `createTransaction` (see
  `docs/durable-transactions.md`).
- Any external `rdfjs.Store` — e.g. `@wazootech/worlds-sqlite`'s `SqliteStore`, or
  `@wazootech/worlds-cloudflare`'s `D1RdfjsStore`.

`src/quad-store.ts` is the adapter layer between the evaluator and the store:

| Function                                                                                               | Role                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`matchQuads(store, s,p,o,g)`](https://github.com/wazootech/sparql-engine/blob/main/src/quad-store.ts) | Resolves the store's `match()` **stream** into an array                                                                                                              |
| [`buildQuadIndex(quads)`](https://github.com/wazootech/sparql-engine/blob/main/src/quad-store.ts)      | O(1) positional buckets `bySubject/byPredicate/byObject` keyed by [`termKey`](https://github.com/wazootech/sparql-engine/blob/main/src/term/identity.ts)             |
| [`probeQuadIndex(index, ...)`](https://github.com/wazootech/sparql-engine/blob/main/src/quad-store.ts) | Picks the smallest constrained bucket, filters the rest positionally                                                                                                 |
| [`GraphScopedStore`](https://github.com/wazootech/sparql-engine/blob/main/src/quad-store.ts)           | Read-only view fixing the graph term of every scan — GRAPH scoping with no call-site awareness                                                                       |
| [`namedGraphs(store)`](https://github.com/wazootech/sparql-engine/blob/main/src/quad-store.ts)         | Enumerates `GRAPH ?g` candidates                                                                                                                                     |
| [`buildDatasetStore(...)`](https://github.com/wazootech/sparql-engine/blob/main/src/quad-store.ts)     | Materializes the active dataset for `FROM`/`FROM NAMED` into a fresh [`MemoryStore`](https://github.com/wazootech/sparql-engine/blob/main/src/store/memory-store.ts) |

### Scan → hash join

[`scanEntry()`](https://github.com/wazootech/sparql-engine/blob/main/src/evaluator/join.ts)
(`src/evaluator/join.ts`) resolves a triple pattern (subject/predicate/object),
runs **one**
[`matchQuads`](https://github.com/wazootech/sparql-engine/blob/main/src/quad-store.ts)
scan for its constant positions, and returns a
[`ScanEntry`](https://github.com/wazootech/sparql-engine/blob/main/src/evaluator/join.ts)
carrying the pre-fetched `candidates`.

[`joinTriplePattern()`](https://github.com/wazootech/sparql-engine/blob/main/src/evaluator/join.ts)
is a hash join over those candidates:

1. If any incoming binding already binds a pattern variable, the candidates are
   indexed once with
   [`buildQuadIndex`](https://github.com/wazootech/sparql-engine/blob/main/src/quad-store.ts).
2. Each binding resolves its variable positions against the index
   ([`probeQuadIndex`](https://github.com/wazootech/sparql-engine/blob/main/src/quad-store.ts))
   instead of issuing a stream round trip per binding.
3. New bindings extend the input binding; a variable already bound to a
   different term invalidates the match (checked with
   [`sameRdfTerm`](https://github.com/wazootech/sparql-engine/blob/main/src/term/identity.ts)).

Result bindings are
[`TermBinding`](https://github.com/wazootech/sparql-engine/blob/main/src/evaluator/join.ts)
(`Record<string, rdfjs.Term>`), so terms stay in RDF/JS space for the whole
evaluation and are converted to the
[`SparqlValue`](https://github.com/wazootech/sparql-engine/blob/main/src/sparql-engine-interface.ts) wire
format exactly once, at the response boundary
([`rdfTermToSparqlValue`](https://github.com/wazootech/sparql-engine/blob/main/src/term/convert.ts),
`src/term/convert.ts`).

### Property paths

[`scanPathEntry()`](https://github.com/wazootech/sparql-engine/blob/main/src/evaluator/join.ts)
pre-computes the (subject, object) **pair set** a path connects: from a constant
endpoint, or from every graph node when both ends are variables. Pairs are
deduplicated unless the path is multiset
([`isMultisetPath`](https://github.com/wazootech/sparql-engine/blob/main/src/evaluator/join.ts),
the path operators `^`, `/`, `|`). `pathSteps()` evaluates one path step from an
anchor with recursive traversal: inverse `^`, sequence `/`, alternative `|`,
zero-or-one `?`, reflexive-transitive `*` and `+` (BFS with a visited set), and
negated property sets `!`.
[`joinPathPattern()`](https://github.com/wazootech/sparql-engine/blob/main/src/evaluator/join.ts)
joins the pair set against the incoming bindings.

### Graph scoping & datasets

- `GRAPH <g> { ... }` runs the inner patterns against
  `new GraphScopedStore(store, graphTerm)` — the whole inner pipeline (joins,
  paths, OPTIONAL, MINUS, nested GRAPH) stays graph-scoped without any of them
  knowing. `GRAPH ?g` additionally enumerates
  [`namedGraphs(dataset)`](https://github.com/wazootech/sparql-engine/blob/main/src/quad-store.ts):
  every named graph of the dataset, whichever graph is active. A subquery or a
  `WITH` update keeps the active graph for its plain patterns, and
  `datasetStoreOf` finds the dataset under that view for `GRAPH` and `EXISTS`.
- `GRAPH <g> { ... }` has no solutions when `<g>` is not a named graph of the
  dataset (SPARQL 1.1 §18.6), even for a pattern that needs no quad, such as
  `{}` or `VALUES`. RDF/JS stores hold no empty graphs, so a graph exists while
  it holds a quad, and `CREATE GRAPH` adds nothing. `graphExists`
  (`src/graph-exists.ts`) runs only when the pattern had solutions. It uses what
  the evaluation's other reads showed, and otherwise reads the graph up to its first
  quad. Your store's `match(null, null, null, graph)` decides what that costs:
  a store that pages or sorts can read far more than one row.
- `FROM <g>` / `FROM NAMED <g>` materialize the active dataset
  ([`buildDatasetStore`](https://github.com/wazootech/sparql-engine/blob/main/src/quad-store.ts))
  and evaluate the WHERE against it (see `SparqlEvaluator.bgpEvaluatorFor`,
  `src/evaluator/sparql-evaluator.ts`). FROM graphs merge into the default graph
  (deduplicated); FROM NAMED graphs become the dataset's named graphs, including
  any the store has no quads for (`QueryDataset`, SPARQL 1.1 §13.2).

## Stage 5 — Result assembly

- **SELECT** — `evaluateSelect()` projects
  [`TermBinding`](https://github.com/wazootech/sparql-engine/blob/main/src/evaluator/join.ts)s
  with
  [`rdfTermToSparqlValue`](https://github.com/wazootech/sparql-engine/blob/main/src/term/convert.ts)
  and builds the `head.vars` list (`*` lists every variable in scope in the
  `WHERE` clause and its `VALUES` block, whether or not any row binds it).
- **ASK** — `bindings.length > 0` (SPARQL 1.1 §16.3).
- **CONSTRUCT** — `evaluateConstruct()` instantiates the template per solution:
  variables resolve from the binding, template blank nodes mint fresh labels per
  solution (§16.2.1), reified templates expand via
  [`expandReifiedTriples`](https://github.com/wazootech/sparql-engine/blob/main/src/evaluator/reified.ts)
  (`src/evaluator/reified.ts`), and the result is an RDF graph — duplicates
  collapse by [`termKey`](https://github.com/wazootech/sparql-engine/blob/main/src/term/identity.ts).
- **DESCRIBE** — `evaluateDescribe()` collects IRIs/bnodes from the DESCRIBE
  list and each solution's bindings, then emits each resource's outgoing arcs
  (the [Comunica](https://comunica.dev/)-parity description shape).

## Memory & asynchrony model

- **Indexed scans at the store, lazy between patterns.** `ScanEntry.candidates`
  is a fully drained
  [`matchQuads`](https://github.com/wazootech/sparql-engine/blob/main/src/quad-store.ts)
  result — the engine favors pre-fetched + indexed scans over per-binding stream
  round trips — but a multi-pattern BGP composes generator joins
  ([`joinTriplePatternLazy`](https://github.com/wazootech/sparql-engine/blob/main/src/evaluator/join.ts))
  that stream the intermediate binding flow instead of materializing an array
  per pattern. The eager array join
  ([`joinTriplePattern`](https://github.com/wazootech/sparql-engine/blob/main/src/evaluator/join.ts))
  remains the fast path for a single-pattern BGP (no chain to stream, and
  measurably lighter for the unselective full-scan case), for the reordered BGP
  path whose cost estimate needs the full materialized result set, and for the
  synchronous EXISTS hooks. CONSTRUCT template instantiations emit per solution
  straight into the dedup set, so peak holds the dedup key set plus the graph
  instead of that plus every constructed quad (issue
  [#74](https://github.com/wazootech/sparql-engine/issues/74)).
- **Streams only at the store boundary.** `rdfjs.Stream` is consumed exactly
  once, in
  [`matchQuads`](https://github.com/wazootech/sparql-engine/blob/main/src/quad-store.ts)
  (`src/quad-store.ts`), using the standard `data`/`end`/`error` event protocol.
  [`MemoryStream`](https://github.com/wazootech/sparql-engine/blob/main/src/store/quad-stream.ts)
  implements that protocol with zero dependencies (flow mode on `data`, pull
  mode on `read`/`readable`, completion-only on bare `end`), keeping the package
  browser-friendly.
- **EXISTS snapshot.** Queries containing `EXISTS`/`NOT EXISTS` resolve a
  synchronous snapshot (`quads` +
  [`QuadIndex`](https://github.com/wazootech/sparql-engine/blob/main/src/quad-store.ts))
  once per group via `BgpEvaluator.prepareExistsIndex()` in
  `src/evaluator/bgp-evaluator.ts` — the **synchronous** `evaluateExists`
  hook probes it. The resolved snapshot is captured for the call and threaded
  explicitly through every EXISTS hook, so a concurrent `execute()` whose cache
  rebuilds can never swap it mid-evaluation (issue
  [#72](https://github.com/wazootech/sparql-engine/issues/72)). The store's
  mutation version still invalidates the cache, so updates between queries never
  see stale data, and repeat evaluations of an unchanged store skip the drain
  entirely.
- **What EXISTS reads.** A `MemoryStore` gives the snapshot its whole dataset.
  From any other store, such as D1 or SQLite, `collectExistsScans`
  (`src/evaluator/collect-exists-scans.ts`) lists one scan per triple pattern
  and path step inside every `EXISTS` of the group, narrowed by its constants
  and graph, and `ExistsReads` (`src/evaluator/exists-reads.ts`) reads each scan
  once: per request for a store without a `version`, per version otherwise. The
  snapshot must hold every quad a probe can look at, so some patterns read a
  whole graph: `?s ?p ?o`, `?s :p* ?o` and `?s !:p ?o`. A `GRAPH` body that can
  match nothing, such as `GRAPH ?g {}`, also needs to know which graphs exist. A
  partial snapshot never serves the main joins.
- **At most one full read.** D1 walks every row for a scan with neither a subject
  nor an object, whatever its predicate or graph. When `EXISTS` needs one of
  those and any other scan, `planExistsReads`
  (`src/evaluator/exists-read-plan.ts`) reads the graph they share once instead,
  or else the dataset. `WHERE` and the solution modifiers are planned together. A
  store without a `version` therefore gets at most one such read per query for
  `EXISTS`, or two when an `EXISTS` is in the projection or modifiers of a
  subquery in `GRAPH ?g`, which waits until the named graphs are known. A store
  with a `version` gets at most two until it changes, unless requests overlap.
  Scans with a constant subject or object have no such bound: on D1 each one with
  many matches can cost a full walk. All scans run a few at a time
  (`src/evaluator/run-exists-scans.ts`).
- **A store can ask for one full read.** Only the store knows whether many narrow
  scans cost it more than one read of everything, as on a D1 database without the
  indexes for them. If its optional `readsNarrowly()` gives `false`, `ExistsReads`
  reads the dataset once for every `EXISTS` of the request, fully specified triples
  included. `prepareExists` (`src/evaluator/prepare-exists.ts`) then waits with an
  `EXISTS` in the projection or modifiers until its `WHERE` clause has run, as
  nothing is gained by planning them together. See
  [the contract](03-api-contracts.md#how-a-store-is-read-for-exists).
- **EXISTS is not one point in time.** Its scans, like those of ordinary joins,
  are separate reads. If another writer commits between two of them, one shows
  the store before that commit and the other after it. Run queries that need one
  consistent state against a store that provides it, such as a database snapshot.
- **Identity & hashing.**
  [`termKey`](https://github.com/wazootech/sparql-engine/blob/main/src/term/identity.ts)
  (`src/term/identity.ts`) is a sound RDF-term equality key used for all hashing
  (quad indexes, dataset dedup, DISTINCT, grouping);
  [`sameRdfTerm`](https://github.com/wazootech/sparql-engine/blob/main/src/term/identity.ts) does
  structural comparison, including RDF 1.2 triple terms (graph is not part of
  triple-term identity).
- **Exact numerics.** xsd:integer arithmetic and SUM stay exact via BigInt;
  decimal SUM uses BigInt significand/scale alignment (`exactDecimalSum`,
  `src/evaluator/aggregate.ts`); decimal `+ - * /`, comparisons and
  `ABS`/`CEIL`/`FLOOR`/`ROUND` use the same exact form
  (`src/evaluator/numeric-arithmetic.ts`), and a decimal quotient keeps at least 18
  fractional digits, truncated, as Oxigraph does; the canonical XPath double lexical form comes
  from `canonicalDouble` (`src/term/numeric.ts`).

## Update path

SPARQL updates bypass the query evaluator:

```
SparqlRequest.query
  → UpdateEvaluator.executeUpdate()   src/evaluator/update-evaluator.ts
      → one transaction per request (createTransaction) OR direct add/remove
        (held in memory and written together when a limit is set)
        (several operations in one transaction read through PendingChangesStore)
      → applyOperation per UpdateOperation (src/evaluator/apply-operation.ts)
          insert / delete (DATA templates)
          insertdelete   (INSERT WHERE, DELETE WHERE, DELETE/INSERT)
          clear / drop / create / add / copy / move / load
      → commit() atomically, rollback() on error
```

Key mechanics: WHERE forms evaluate with the same
[`BgpEvaluator`](https://github.com/wazootech/sparql-engine/blob/main/src/evaluator/bgp-evaluator.ts);
`deleteMatches()` scans each delete template once and probes an in-memory
[`QuadIndex`](https://github.com/wazootech/sparql-engine/blob/main/src/quad-store.ts)
per solution (deduplicated removes); INSERT template blank nodes are fresh per
execution, with labels no other engine or process makes; LOAD remaps document blank nodes per LOAD; `COPY`/`MOVE`
snapshot the source before clearing the destination; `LOAD` parses the document
with the in-repo Turtle/TriG/N-Triples/N-Quads parser
(`src/parser/turtle-parser.ts`) and content-sniffs the format.

## Module interaction map

```
src/mod.ts  ── public exports ────────────────►  consumers (npm @wazootech/sparql-engine)
   │
   ├── sparql-engine-interface.ts   SparqlEngineInterface / SparqlRequest / SparqlResponse
   │
   ├── wazoo-sparql-engine.ts       WazooSparqlEngine (orchestrator)
   │       │  │
   │       │  └── evaluator/sparql-evaluator.ts    query dispatch
   │       │          ├── evaluator/select-bindings.ts     WHERE and solution modifiers
   │       │          ├── evaluator/construct-results.ts   template instantiation
   │       │          ├── evaluator/describe-results.ts    resource descriptions
   │       │          ├── evaluator/bgp-evaluator.ts   pattern algebra + EXISTS
   │       │          │     ├── evaluator/join.ts      hash joins, paths, sync paths
   │       │          │     ├── planner/plan-joins.ts           join order search
   │       │          │     ├── planner/join-cost-estimator.ts  cost model
   │       │          │     ├── planner/pattern-statistics.ts   statistics source
   │       │          │     ├── evaluator/expression-evaluator.ts  expressions/FILTER
   │       │          │     ├── evaluator/reified.ts   RDF 1.2 reifier expansion
   │       │          │     └── quad-store.ts          store adapters, indexes
   │       │          ├── evaluator/select-pipeline.ts SELECT post-processing
   │       │          ├── evaluator/aggregate.ts       GROUP BY + aggregates
   │       │          └── evaluator/expression-utils.ts EXISTS/aggregate detection
   │       │
   │       └── evaluator/update-evaluator.ts   update evaluation
   │               ├── quad-store.ts
   │               ├── parser/turtle-parser.ts (LOAD)
   │               └── store/... (QuadWriteStore: addQuad/removeQuad)
   │
   ├── parser/sparql-parser.ts → parser/mod.ts → parser/parser.ts (generated)
   │       └── term/data-factory.ts (zero-dep term construction)
   │
   ├── store/quad-index.ts     canonical quads and positional buckets
   ├── store/memory-store.ts   rdfjs.Store implementations (external: @wazootech/worlds-sqlite)
   │
   └── term/  identity · convert · canonical · numeric · ordering · datetime ·
               hash · data-factory   (term algebra shared by every layer)
```

The `term/` module is the shared substrate: identity
([`termKey`](https://github.com/wazootech/sparql-engine/blob/main/src/term/identity.ts),
[`sameRdfTerm`](https://github.com/wazootech/sparql-engine/blob/main/src/term/identity.ts)),
conversion between AST terms, RDF/JS terms, and the wire format, canonical forms
for differential parity, numeric promotion, and the SPARQL §12.4 term ordering
used by ORDER BY, MIN/MAX, and DISTINCT.
