---
title: Wiki Index
layout: default
---

# [@wazootech/sparql-engine](https://www.npmjs.com/package/@wazootech/sparql-engine) — Code Wiki

Developer documentation for the Wazoo
[SPARQL 1.1](https://www.w3.org/TR/sparql11-query/) & 1.2 query and update
engine over RDF/JS Quad Stores. This wiki is an application-first tour of the
engine: how queries are parsed, optimized, and evaluated; the public API
contracts; the physical source map; and how to test and benchmark the engine.

The content is verified against the codebase and the exported symbol
inventory of the public surface (`src/mod.ts`). Every file path below is
relative to the repository root.

## Pages

| Page                                                    | What it covers                                                                                                                              |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| [01 — Developer Quickstart](01-quickstart.md)           | Setup, install, running queries, test suites, CI tasks                                                                                      |
| [02 — Architecture & Pipeline](02-architecture.md)      | Query lifecycle, algebra, joins, memory model, stores                                                                                       |
| [03 — API Contracts](03-api-contracts.md)               | [`SparqlEngineInterface`](https://github.com/wazootech/sparql-engine/blob/main/src/sparql-engine-interface.ts), request/response envelopes, |
|                                                         | feature matrix, extensibility seams                                                                                                         |
| [04 — Source Map](04-source-map.md)                     | Directory walkthrough, file → symbol → doc mapping                                                                                          |
| [05 — Verification & Testing](05-testing.md)            | Unit/parity/[W3C](https://www.w3.org/) suites, benchmarking, debugging                                                                      |
| [06 — Supplemental Context](06-supplemental-context.md) | Datasets, W3C suite notes, divergences, metadata                                                                                            |
| [08 — Wiki Maintenance](08-maintenance.md)              | The sync procedure: keep this wiki truthful to `main`                                                                                       |

Related in-repo documents:
[ARCHITECTURE.md](https://github.com/wazootech/sparql-engine/blob/main/ARCHITECTURE.md)
(topology and `@wazootech/worlds-sdk` relationship),
[CONTEXT.md](https://github.com/wazootech/sparql-engine/blob/main/CONTEXT.md)
(glossary), and [`docs/durable-transactions.md`](durable-transactions.md)
(durable SQLite backend — the store moved to `@wazootech/worlds-sqlite`, pointer kept).
[Decision Log](decisions.md) says what was tried in join planning and store reads,
and why it was kept or dropped.
[Native Build](native-build.md) explains the scriptc coverage report and its
dynamic tier.

## One-paragraph map

```
SPARQL string
   │  WazooSparqlEngine.execute()            src/wazoo-sparql-engine.ts
   ▼
SparqlParser.parse()                         src/parser/sparql-parser.ts
   │  sparqljs-compatible AST                src/parser/ast.ts
   ▼
SparqlEvaluator.evaluateQuery()              src/evaluator/sparql-evaluator.ts
   │  BgpEvaluator (pattern algebra)         src/evaluator/bgp-evaluator.ts
   │  join.ts (hash joins, property paths)   src/evaluator/join.ts
   │  select-pipeline.ts (group/order/etc.)  src/evaluator/select-pipeline.ts
   ▼
rdfjs.Store (MemoryStore, any external)  src/store/, src/quad-store.ts
```

Updates take a parallel path through `UpdateEvaluator.executeUpdate()`
(`src/evaluator/update-evaluator.ts`) with optional atomic transactions.

## Footprint at a glance

The charts below summarize what the engine costs to ship and run versus the
reference engines. The numbers they plot live in the root `README.md`
(regenerated from `bench/*-data.json`); the methodology is on
[07 — Benchmarking & Performance](07-benchmarking.md):

<figure>
  <img src="assets/chart-library-size.svg" alt="Bar chart of engine footprints on disk">
  <figcaption><b>Fig 1 — Library size on disk.</b> One bar per engine; bar
  length is proportional to total installed size (values in binary MiB, share
  of the combined total in parentheses). Wazoo (green) is a sliver against
  Comunica’s transitive closure (orange); oxigraph (blue) sits between.</figcaption>
</figure>

<figure>
  <img src="assets/treemap-memory.svg" alt="Treemap of peak resident memory per engine and workload">
  <figcaption><b>Fig 2 — Peak resident memory during execution</b> (10k-person graph).
  One panel per workload (full scan, nested EXISTS); within each, the three
  engines’ tiles are scaled by their peak resident memory (RSS).</figcaption>
</figure>

**Latency** — average per-query-class latency, lower is better; the committed
chart (full methodology in
[07 — Benchmarking & Performance](07-benchmarking.md), numbers in the root
`README.md`):

<figure>
  <img src="assets/chart-latency.svg" alt="Bar chart of average query latency per query class for wazoo, Comunica, and Oxigraph">
  <figcaption><b>Fig — Query latency by class.</b> One row per query class;
  three bars per row (wazoo green, Comunica orange, Oxigraph blue), bar length
  proportional to average latency within the row — lower is better. Snapshot
  from `bench/latency-data.json`, regenerated by `bun run bench:latency`.</figcaption>
</figure>

## Keeping this wiki in sync

`docs/` is maintained by a **Git-anchored delta process** (the approach
LangChain's OpenWiki uses): `docs/.sync-base` records the last-synced commit,
and syncing means diffing `origin/main` forward from that anchor and editing
only the affected pages — never regenerating. The procedure — structure verified
from `git ls-tree` and `git grep`; this wiki uses the drift-free
`detail_level: minimal` style, so no line numbers or counts — is codified in the
sync prompt and documented on
[08 — Wiki Maintenance](08-maintenance.md). If you land a source change, sync
the wiki the same way.

## Site setup

The wiki is published at <https://sparql-engine.wazoo.dev>, with the playground
at `/playground/`. `scripts/build-site.sh` builds `docs/` with Jekyll (the
github-pages gem) into `site/`, and Cloudflare Workers Builds deploys it on
every push to `main` (`wrangler.jsonc`). Other branches get a preview at
`<branch>.preview.sparql-engine.wazoo.dev`. This `README.md` is the landing page
and the `0X-*.md` pages are linked from it.

The old address, `wazootech.github.io/sparql-engine/`, redirects to the same
path on the new host (`.github/workflows/pages.yml`).
