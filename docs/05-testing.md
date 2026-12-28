---
title: Verification & Testing
layout: default
---

# Verification & Testing

How the engine is verified — unit tests, differential parity, the
[W3C](https://www.w3.org/) gates, benchmarking, and debugging the query
pipeline.

## The verification pyramid

```
      W3C differential gates        test/w3c/ (vs Comunica + spec results)
    Differential parity             test/parity/ (vs Comunica, 1:1)
  Unit / integration tests          src/**/*.test.ts
Typecheck + lint + fmt + parser     bun run check / lint; bun run fmt:check / lint / check / parser:check
```

Every layer runs in CI (`.github/workflows/ci.yml`): the `ci` job runs
`bun run ci` (plus a compiled-binary smoke step), `package` installs the packed npm
package and uses it on Node.js, Bun and Deno, on Linux and Windows,
`w3c-parity` runs `bun run test:w3c` + `bun run test:exists-ref`,
`heldout-fuzz` runs the seeded differential fuzz with a fresh seed per run,
`latency-snapshot` re-checks the committed bench inventory, `docs-drift`
enforces the wiki's `detail_level` guardrail (`L<line>` citations fail),
`docs-links` fails on wiki link rot, and `publish.yml` runs `bun run ci`
and the package check before `npm publish`.

## Task reference

| Task                          | Command                        | What it runs                                                                                                          | Gating                     |
| ----------------------------- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| `bun run test`                | `bun test --timeout 120000`    | All unit + integration + parity `*.test.ts` files                                                                     | ci                         |
| `bun run check`               | `bun check`                    | Typecheck the package                                                                                                 | ci                         |
| `bun run fmt:check`           | `bun fmt --check`              | Source **and markdown** formatting (width 80)                                                                         | ci                         |
| `bun run lint`                | `oxlint`                       | Lint                                                                                                                  | ci                         |
| `bun run parser:check`        | `generate-parser.ts --check`   | Generated `parser.ts` in sync with `sparql.jison`                                                                     | ci                         |
| `bun run bench:check`         | `bench/budget.ts`              | Perf regression budget (vs `bench/baseline.json`)                                                                     | ci                         |
| `bun run test:exists-ref`     | `test/w3c/exists-ref.ts`       | EXISTS/NOT EXISTS subquery surface vs Oxigraph                                                                        | ci + w3c-parity            |
| `bun run test:sparql12:gap`   | `test/w3c/sparql12-gap.ts`     | RDF 1.2 eval-triple-terms gap suite                                                                                   | ci                         |
| `bun run test:sparql12`       | `test/w3c/sparql12-main.ts`    | W3C [SPARQL 1.2](https://www.w3.org/TR/sparql12-query/) tests + in-repo syntax samples                                | ci                         |
| `bun run test:rdf11`          | `test/w3c/rdf-differential.ts` | RDF 1.1 Turtle/TriG/N-Triples/N-Quads vs n3                                                                           | ci                         |
| `bun run test:rdf12`          | `test/w3c/rdf-classify.ts`     | RDF 1.2 syntax classifier                                                                                             | ci                         |
| `bun run publish:check`       | `test/publish-graph-check.ts`  | Default export graph has no `node:`/`npm:` runtime imports                                                            | ci                         |
| `bun run ci`                  | —                              | All of the above in dependency order                                                                                  | ci job                     |
| `bun run test:w3c`            | `test/w3c/w3c-main.ts`         | [SPARQL 1.1](https://www.w3.org/TR/sparql11-query/) evaluation-core differential vs [Comunica](https://comunica.dev/) | w3c-parity job             |
| `bun run test:heldout-fuzz`   | `bench/heldout-fuzz.ts`        | Seeded differential fuzz vs Comunica + Oxigraph on generated data and queries                                         | heldout-fuzz job           |
| `bun run test:fuzz`           | `test/fuzz/expression-fuzz.ts` | Expression property test vs Oxigraph, many cases (`--runs`, `--seed`)                                                 | manual                     |
| `bun run docs:link-check`     | `docs/link-check.ts`           | Wiki link rot: every external markdown link (npm/GitHub/W3C/…) must resolve (404/410 fails)                           | docs-links job             |
| `bun run bench:latency:check` | `bench/latency-check.ts`       | Committed `bench/latency-data.json` bench inventory matches a fresh run                                               | latency-snapshot job       |
| `bun run test:ref`            | `test/w3c/ref-crosscheck.ts`   | Allowlisted divergence audit vs Oxigraph + N3.js                                                                      | manual (on grammar change) |
| `bun run bench`               | `bench/*_bench.ts` files       | Three-engine benchmarks                                                                                               | manual                     |

| `bun run bench:latency` | `bench/latency-chart.ts` | Render `bench/latency-data.json` → `docs/assets/chart-latency.svg` | manual |
| `bun run check:package` | `scripts/check-package.ts` | Installs the packed `dist/` in an empty project: every export loads, the types compile, and Node.js, Bun and Deno give the same result | package job + publish job |

## Unit & integration tests

Tests use `node:test` and `node:assert/strict` and run on Bun (`bun test
--timeout 120000`, the `ci` job; the default 5 s timeout is too short for the cold
comunica parity suites). `bun test` discovers `*.test.ts` alongside sources and
under `test/`:

```bash
bun test src/               # engine internals only (fast loop)
bun test src/wazoo-sparql-engine.test.ts   # single file
bun test -t "exists"        # filter by test name substring
bun run test                # the whole suite, as CI runs it
```

Covered areas: parser (`src/parser/mod.test.ts`, `turtle-parser.test.ts`), store
semantics (`src/store/memory-store.test.ts`), quad-store adapters
(`src/quad-store.test.ts`), the join engine (`src/evaluator/join.test.ts`), the
planner (`src/planner/*.test.ts`), term algebra (`src/term/term.test.ts`),
serializers (`src/serialize/*.test.ts`), updates
(`src/evaluator/update-evaluator.test.ts`), and the engine integration suite
(`src/wazoo-sparql-engine.test.ts`) — including the concurrent-`execute()`
isolation tests for the EXISTS snapshot (issue
[#72](https://github.com/wazootech/sparql-engine/issues/72)).

## Differential parity (the project's core test)

The parity reference is `@comunica/query-sparql-rdfjs-lite@5.5.0`. All
comparisons with Comunica in `src/` refer to this version. The exact dev
dependency in `package.json` and the frozen Bun lockfile keep the query,
update, W3C and held-out fuzz suites on the same engine.

When changing the reference, update the pin and this page together, regenerate
`bun.lock`, and run `bun test test/parity`, `bun run test:w3c` and
`bun run test:heldout-fuzz`. Review any differences against the rules below.

- Each case seeds both engines with identical RDF/JS stores, runs the same
  query, and deep-compares observable results: SELECT bindings (with ORDER BY
  emission order compared exactly), ASK booleans, CONSTRUCT quads, and — for
  updates — final store contents.
- **Blank nodes compare by identity, not label.** Comunica skolemizes blank-node
  labels to `bc_<sourceId>_<label>`; the harness strips the prefix
  (`normalizeComunicaBlankNodeLabel` in `test/parity/parity-harness.ts`) because
  SPARQL 1.1 result semantics treat labels as scoped and opaque. A dedicated
  test locks in this known difference against real Comunica output, so the
  normalization stays verified rather than assumed.
- **Numeric results compare by value, not spelling.** SPARQL does not fix the
  lexical form of a computed `xsd:decimal`, `xsd:float` or `xsd:double`, and
  engines differ: Oxigraph and Comunica <= 5.3 print `3` and `1`, Comunica >=
  5.4 prints the XSD canonical `3.0` and `1.0E0`, and this engine follows
  Oxigraph. SELECT bindings are therefore compared with those three datatypes
  normalized on both sides (`normalizeNumericTerm` in
  `test/parity/parity-canonical.ts`, unit-tested in `parity-numeric.test.ts`).
  CONSTRUCT and update results still compare lexical forms exactly.
- The canonicalization itself is unit-tested:
  `test/parity/canonical-store.test.ts` locks in `canonicalStoreQuads`'
  blank-node substitution — repeated placeholders within one quad (`replaceAll`,
  e.g. the same blank node bound as subject and object), distinct-node
  preservation, and multi-quad isomorphism under relabeling.
- **CONSTRUCT compares under the graph-result contract (issue
  [#87](https://github.com/wazootech/sparql-engine/issues/87)).** A CONSTRUCT
  result is a set of triples: the reference side (Comunica) is normalized to
  graph content — its stream may repeat a triple its graph would not — while the
  wazoo side is compared **as-emitted**. A conforming engine emits no duplicate
  quads (W3C decision #29), so a change that starts emitting duplicates fails
  the gate instead of silently passing; `test/w3c/construct-semantics.test.ts`
  pins the contract with unit tests on `compareConstructRecords`/`dedupeRecords`
  (`test/w3c/runner.ts`).
- Updates canonicalize stores up to blank-node relabeling — two stores pass when
  they agree exactly modulo label identity (the SPARQL contract, since INSERT
  DATA mints fresh labels per execution).
- **Spec-wins divergences**: when Comunica contradicts the spec (e.g. `LIMIT 0`
  ignored, malformed regex throwing), the wazoo engine implements the spec,
  documents the divergence, and skips the parity case — see
  `test/w3c/divergences.ts`.

## W3C suites

`bun run test:w3c` runs the vendored W3C SPARQL 1.1 **evaluation-core**
(aggregates, bind, bindings, cast, construct, exists, functions, grouping,
negation, project-expression, property-path, subquery, and the update
categories) **differentially**: every query runs through both Comunica and the
wazoo engine, and observable results are compared. Categories per test:

- `pass` — both engines agree.
- `gap` — wazoo and Comunica disagree; the gap count is the tracked progress
  metric and the gate stays red until it reaches zero.
- `error` — the runner itself failed, including on a data file it can't read.
- `documented divergence` — keyed in `divergences.ts`; validated against the W3C
  reference result instead of Comunica.
- `conformance` — soft cross-check of the spec-expected result where parseable.

SELECT rows compare by variable name and value, in any row order, with blank
nodes equal up to consistent renaming (`selectRecord` and `isomorphicMultiset`
in `test/w3c/compare.ts`).

`test:sparql12` doesn't use Comunica. It has two parts, counted separately:

- W3C tests (`eval-triple-terms` and `expression`): each result is compared with
  the W3C result file, whether rows and variable names, an ASK answer, or quads
  with their graph. Rows must also follow the query's `ORDER BY`, as far as
  SPARQL fixes the order and the sort variables are in the result. A fixture that can't be read, or an evaluation test without a
  result file, is an error.
- Syntax samples: the other categories hold short queries written in this repo.
  They use W3C category names but aren't W3C tests. They are only parsed.

The rest of the W3C SPARQL 1.2 suite isn't vendored yet. `test:sparql12:gap`
runs `eval-triple-terms` alone, with a longer report.

The RDF syntax gates validate the in-repo Turtle/TriG/N-Triples/N-Quads parser
backing `LOAD`:

- `test:rdf11` — differential vs `n3@2.2.0` on accept/reject **and** resulting
  quads (up to blank-node relabeling); negative tests are gated absolutely.
- `test:rdf12` — manifest classifier: positive syntax must parse, negative must
  be rejected, eval tests must be isomorphic to their `.nt`/`.nq` reference.
- `test:ref` — audits every allowlisted divergence against Oxigraph and N3.js so
  no accepted-but-universally-rejected construct slips in.

All fixtures are vendored under `test/w3c/fixtures/` (no network needed);
refresh instructions live in `test/w3c/README.md`.

## Held-out differential fuzz

The W3C suite, the parity suite, and the bench queries are all in the repo, so
they were all visible while the engine was built. `bench/heldout-fuzz.ts` is the
blind check: it generates a random dataset and random queries at runtime from a
seed and runs every query through wazoo, Comunica, and Oxigraph over identical
data. No generated case existed in the repo before the run, and the engine is
never modified to pass it.

The gate fails only when wazoo is the lone outlier: both reference engines agree
with each other and disagree with wazoo, all three disagree, or an engine
errors. A mismatch where wazoo agrees with one reference engine is a
reference-engine divergence (for example Comunica's ORDER BY output not being
sorted, or Oxigraph deduplicating alternation branches), reported in the log and
the JSON report but not a wazoo regression. Known reference divergences are
documented in the script header. CI runs a different seed on every run for
coverage; the default seed reproduces a run locally, and the report is uploaded
as a CI artifact with the seed recorded in it.

## Expression property test

`test/fuzz/` is a [fast-check](https://fast-check.dev/) differential property
test against Oxigraph. It generates typed literals (integers, decimals,
doubles, floats, `xsd:int`, strings, language-tagged strings, booleans) and
expression trees over them (arithmetic, comparison, logical operators, `STR`,
`ABS`, `ROUND`, `CEIL`, `FLOOR`, `CONCAT`, `STRLEN`, `UCASE`, `LANG`, `IF`,
`COALESCE`, `ISNUMERIC`, `sameTerm`), runs each in `BIND` or `FILTER` over a
random `VALUES` table, and compares the normalized results. It found
[#344](https://github.com/wazootech/sparql-engine/issues/344).

- `expression-differential.test.ts` runs a few hundred cases from a fixed seed
  as part of `bun run test`.
- `bun run test:fuzz --runs 100000 --seed 42` runs many more locally and
  prints the shrunk counterexample, with the seed and path that replay it.
- `expression-normalize.ts` lists the result normalizations (spellings that
  differ but mean the same value), `expression-exclusions.ts` the cases left
  out, and `expression-explanations.ts` the disagreements explained by checking
  intermediate values. Each entry gives its reason: an intended difference from
  Oxigraph or an open issue. Fixing an issue removes its entry.

## EXISTS snapshot test

`test/fuzz/join-lookups.test.ts` generates datasets and joins, and checks that
looking terms up gives the rows of reading every pattern in full.
`src/wazoo-sparql-engine-join-lookups.test.ts` lists the exact reads, and its `-cost`
sibling checks that lookups never multiply the rows of a join. The `-rounds` sibling
checks which reads run together, that no term is read twice, and that every paused
read is closed. `src/evaluator/read-with-lookups.test.ts` checks how reads wait for
each other. Set `JOIN_LOOKUP_RUNS` for more cases.

`test/fuzz/optional-reads.test.ts` does the same for `OPTIONAL`, `UNION`, groups,
`MINUS` and `GRAPH` after known solutions (`optional-arbitrary.ts`), and also compares
the rows with Oxigraph, or with Comunica where that differs. Set `OPTIONAL_FUZZ_RUNS`
and `OPTIONAL_FUZZ_SEED` for a longer run.
`src/wazoo-sparql-engine-solution-lookups.test.ts` lists the exact reads.

`test/fuzz/exists-snapshot.test.ts` generates datasets and queries with `EXISTS`
in every clause (`exists-arbitrary.ts`). It checks that a store with only
`match()`, from which `EXISTS` reads just what its patterns need, gives the same
rows as a `MemoryStore`, where it sees the whole dataset. Set `EXISTS_FUZZ_RUNS`
and `EXISTS_FUZZ_SEED` for a longer run.
`test/fuzz/exists-full-reads.test.ts` checks on the same queries that `EXISTS`
adds at most one scan without a subject and an object, which D1 answers by
walking everything. `src/wazoo-sparql-engine-exists-reads.test.ts` lists the
exact reads of each query shape (issue
[#412](https://github.com/wazootech/sparql-engine/issues/412)).
The two fuzz tests also run stores whose `readsNarrowly()` gives `false`, and
the second one also runs the queries as updates of one or more operations.
`src/wazoo-sparql-engine-reads-narrowly.test.ts` covers that method for queries,
and `src/wazoo-sparql-engine-update-reads-narrowly.test.ts` for updates.

## Mutation testing (pilot)

`bun run mutation` runs [StrykerJS](https://stryker-mutator.io/) on
`src/quad-store.ts` against `src/quad-store.test.ts` (issue
[#267](https://github.com/wazootech/sparql-engine/issues/267)). It is
report-only: no CI job runs it and no score breaks a build. The text report goes
to stdout and the HTML report to `reports/mutation/mutation.html`.

- It needs Node 22 or newer. Use the package script: a bare `npx stryker` can
  download the unrelated, deprecated `stryker` package instead.
- Stryker has no Bun runner, so `stryker.config.json` uses the command runner.
  That runner reports no coverage, so every mutant runs the whole command: keep
  the command as narrow as the files in `mutate`.

`stryker.serialize.config.json` and `stryker.planner.config.json` mutate one
folder each against that folder's tests, with JSON and HTML reports named after
the folder: `bun run mutation stryker.serialize.config.json`.

`stryker.aggregate-numeric.config.json` mutates the SUM and AVG arithmetic against all
of `bun test src/`, because most evaluator behaviour is tested outside its
folder. Survivors there may still be covered by the W3C and parity suites under
`test/`, which the command does not run.

## Benchmarking

Each tool's methodology is on the dedicated
[07 — Benchmarking & Performance](07-benchmarking.md) page (the measured numbers
live in the root `README.md`); this section covers how to run each tool and what
it gates.

### `bun run bench` — three-engine comparison

`bench/engine_bench.ts` compares the wazoo engine against
`@comunica/query-sparql-rdfjs-lite` and **Oxigraph (WASM)** over an identical
generated graph (400 people, ~1,600 quads, plus named-graph datasets).

Two properties make the timings trustworthy:

1. **Verification first.** Before any timing, every query asserts all three
   engines return identical results (`verifySelectEquality`,
   `verifyAskEquality`, `verifyConstructEquality`, `verifyConstructIsoEquality`
   — CONSTRUCT under the graph-result multiset contract: reference deduplicated,
   wazoo as-emitted (issue
   [#87](https://github.com/wazootech/sparql-engine/issues/87)) — and every
   update asserts identical final store contents on fresh stores
   (`verifyUpdateEquality`). A benchmark of a broken engine fails loudly, not
   silently.
2. **Self-restoring updates.** The timed update deletes and re-inserts the same
   quads, netting to zero per iteration, so the benchmark stores never drift.

Groups cover the feature surface: scan, join, asym-join (reorder on/off),
reorder-chain, ask, construct, update, optional, minus, union, path,
group-aggregate, filter-expr, order-limit, distinct, values-bind, graph, from,
subquery, exists, cast, string-fn, having, reduced, update-ops. The
`reorder-chain` group demonstrates the dynamic join planner (see
[07 — Benchmarking & Performance](07-benchmarking.md)): reordering makes the
worst-case-ordered chain fast, at parity with Oxigraph.

### `bun run bench:check` — regression budget

`bench/budget.ts` is the CI perf gate: it times a few queries against a small
store and fails when a row's median exceeds its budget (see
[07 — Benchmarking & Performance](07-benchmarking.md)).

### `bench/concurrency-probe.ts` — EXISTS concurrency stress

Standalone probe for issue #72 (a concurrent `execute()` must never observe
another call's EXISTS snapshot rebuild). Five queries cover the EXISTS surface —
flat, `NOT EXISTS`, nested, `ORDER BY`, and `GROUP BY` + `OPTIONAL` — over a
300-subject store:

1. **Static-store concurrency** — 40 rounds of the shuffled query mix run via
   `Promise.all`, asserting every round matches the sequential baseline
   byte-for-byte.
2. **Update interleaving** — 20 rounds of a self-restoring DELETE/INSERT UPDATE
   running concurrently with EXISTS queries, asserting no call errors (exact
   results are undefined mid-mutation).

Any error or divergence exits 1:

```bash
bun bench/concurrency-probe.ts
```

The same guarantees are locked in as unit tests in
`src/wazoo-sparql-engine.test.ts`.

### `bun run bench:size` / `bench:size:closures` / `bench:memory` — footprint measurement

Latency is only half the story: the engine is also benchmarked on what it costs
to ship and run (root `README.md` → _Size & memory footprint_):

- `bench:size` — `bench/measure-libs.ts` measures the on-disk footprint a
  consumer must install: the wazoo npm package (zero runtime deps) vs the
  Oxigraph npm package vs Comunica's full transitive closure →
  `bench/size-data.json`. The wazoo file list comes from `npm pack`, so the number
  is what consumers actually install.
- `bench:size:closures` — `bench/measure-closures.ts` walks the value-import
  graph of each package entrypoint (`.`, `./term`, `./store`, `./parser`,
  `./serialize`), skipping type-only imports, and reports the total local bytes
  each one loads (from the serializers to the full engine) →
  `bench/closures-data.json`.
- `bench:memory` — `bench/collect-memory.ts` spawns `bench/memory-probe.ts` per
  engine in an **isolated Bun subprocess** (so only the target engine is
  loaded), reporting peak `process.memoryUsage().rss` over 5 runs on a
  10k-person graph (~55k quads), across a full-scan and a nested-EXISTS workload
  → `bench/memory-data.json`.
- `bench/treemap.ts` renders the JSON snapshots into `docs/assets/chart-*.svg`
  (bar charts) and `docs/assets/treemap-memory.svg` (treemap):

<figure>
  <img src="assets/chart-library-size.svg" alt="Bar chart of engine footprints on disk">
  <figcaption><b>Fig — Library size on disk.</b> One bar per engine; bar
  length is proportional to total installed size (values in binary MiB, share
  of the combined total in parentheses). Wazoo (green) is a sliver against
  Comunica’s transitive closure (orange); oxigraph (blue) sits between.</figcaption>
</figure>

<figure>
  <img src="assets/treemap-memory.svg" alt="Treemap of peak resident memory per engine and workload">
  <figcaption><b>Fig — Peak resident memory during execution</b> (10k-person graph).
  One panel per workload (full scan, nested EXISTS); within each, the three
  engines’ tiles are scaled by their peak resident memory (values in
  MiB).</figcaption>
</figure>

These are machine-specific snapshots, not guarantees — regenerate with the three
tasks above and commit the updated SVGs.

## Debugging guide

### 1. Inspect the parsed AST (the "query plan")

The engine has no separate algebra IR — the sparqljs AST is the closest thing to
a query plan. Dump it:

```bash
bun -e '
import { SparqlParser } from "./src/parser/sparql-parser.ts";
const ast = new SparqlParser().parse(
  "SELECT ?city (COUNT(*) AS ?cnt) WHERE { ?s <http://example.org/city> ?city } GROUP BY ?city HAVING (COUNT(*) > 1) ORDER BY ?city",
);
console.log(JSON.stringify(ast, null, 2));
'
```

You can see the algebra operators the evaluator will run: `group` + `having` +
`order` + projection expressions map 1:1 onto
[`applySelectPipeline()`](https://github.com/wazootech/sparql-engine/blob/main/src/evaluator/select-pipeline.ts)
stages (see [02 — Architecture](02-architecture.md)).

### 2. Inspect what the store sees

The engine evaluates over any `rdfjs.Store`. Dump the store the evaluator uses
to check scoping:

```bash
bun -e '
import { DataFactory, MemoryStore } from "./src/mod.ts";
const { namedNode, literal, quad } = DataFactory;
const store = new MemoryStore();
store.addQuad(quad(namedNode("https://e/s"), namedNode("https://e/p"),
  literal("o"), namedNode("https://e/g")));
console.log(store.getQuads(null, null, null, null));
'
```

[`GraphScopedStore`](https://github.com/wazootech/sparql-engine/blob/main/src/quad-store.ts)
(`src/quad-store.ts`) is a view that fixes the graph term — to trace `GRAPH ?g`
scoping, check which graph term the store view carries.

### 3. Trace a single pipeline stage

- **Join ordering**: `evaluateWithReordering()`
  (`src/evaluator/evaluate-with-reordering.ts`) and `estimateJoinCost()` print the
  estimated cost per remaining pattern; toggle `reorderPatterns: false` in
  [`WazooSparqlEngineOptions`](https://github.com/wazootech/sparql-engine/blob/main/src/wazoo-sparql-engine.ts)
  to compare written order vs planned order.
- **Hash join**:
  [`joinTriplePattern()`](https://github.com/wazootech/sparql-engine/blob/main/src/evaluator/join.ts)
  (`src/evaluator/join.ts`) shows candidate probing;
  `ScanEntry.candidates.length` is the true store cardinality the planner uses.
- **Expressions**: `ExpressionEvaluator.evaluate()` returns `undefined` for type
  errors and unbound variables — a FILTER that silently drops rows is usually an
  EBV error. `filterPasses()` is the FILTER gate.

### 4. Run one case in isolation

```bash
bun test src/evaluator/update-evaluator.test.ts
bun test -t "nested" src/wazoo-sparql-engine.test.ts
bun run test:w3c   # then read the printed per-test report for gap details
```

The W3C runner prints one line per test with its category
(pass/gap/error/divergence/conformance) — grep for `gap` to list the open parity
defects.

### 5. Watch out

- `bun fmt` formats **markdown** too — keep docs at line width 80 or run
  `bun run fmt` before committing.
- The generated `src/parser/parser.ts` is generated; edit `sparql.jison`, not the generated file, and
  run `bun run parser:generate`.
- The durable
  [`SqliteStore`](https://github.com/wazootech/worlds-sdk-ts/blob/main/packages/sqlite/src/sqlite/rdfjs-store/sqlite-store.ts)
  moved to `@wazootech/worlds-sqlite` (2026-08-17); the engine's export graph has no
  `node:` imports, and `bun run publish:check` fails if that changes.
