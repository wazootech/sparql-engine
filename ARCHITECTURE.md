# Architecture

## Topology

`@wazootech/sparql-engine` is a standalone, lightweight SPARQL 1.1 & 1.2 query and
update engine for RDF/JS Quad Stores (`rdfjs.Store`).

```text
[ SPARQL Query String ] 
         │
         ▼
 ┌──────────────┐
 │  Parser      │ (in-repo sparqljs grammar + generated parser)
 └───────┬──────┘
         │
         ▼
 ┌──────────────┐
 │  Evaluator   │ (BGP matching, FILTER, OPTIONAL, UNION, Aggregates)
 └───────┬──────┘
         │
         ▼
 ┌──────────────┐
 │ rdfjs.Store  │ (MemoryStore, or any external rdfjs.Store)
 └──────────────┘
```

In-repo store implementation is `MemoryStore` (in-memory, the default). The
durable `node:sqlite` store that used to ship behind the `./sqlite` subpath
moved to `@wazootech/worlds-sqlite` (2026-08-17), packaged with the worlds impl — see
[`SqliteStore`](https://github.com/wazootech/worlds-sdk-ts/blob/main/packages/sqlite/src/sqlite/rdfjs-store/sqlite-store.ts).
Any external `rdfjs.Store` works — e.g. `@wazootech/worlds-sqlite`'s `SqliteStore`, or
`@wazootech/worlds-cloudflare`'s `D1RdfjsStore`.

## Contracts

- `SparqlEngineInterface`: SPARQL engine execution interface, re-exported
  by `@wazootech/worlds-sdk` (see Relationship to @wazootech/worlds-sdk).
- `SparqlRequest` / `SparqlResponse`: Strongly typed request and response
  envelopes (`select`, `ask`, `construct`, `void`).
- `WazooSparqlTransaction`: Structural interface for atomic SPARQL `UPDATE`
  mutations.

## Relationship to @wazootech/worlds-sdk

`WazooSparqlEngine` implements `SparqlEngineInterface`, the same contract
`@wazootech/worlds-sdk`'s durable backend factory (such as `createSqliteWorldsSdk` from
`@wazootech/worlds-sqlite`) wires into every `Sdk`. The former `@wazootech/worlds-sdk`
`ComunicaSparqlEngine` adapter (which this engine used to mirror as a drop-in
replacement) was removed from the SDK on 2026-08-17; the wazoo engine is now the
only shipped engine. `WazooSparqlTransaction` mirrors the structural shape of
`@wazootech/worlds-sdk`'s `Transaction`, so durable backends can pass their existing
transaction objects.

`@wazootech/worlds-sdk` re-exports these types from this package (no duplication). Behavioral deltas vs the retired adapter: `ComunicaSparqlEngine`
enforced `timeoutMs` and accepted a request-level `baseIri`; the wazoo engine
honors request `baseIri` (the query's `BASE` directive wins when both are
present — decision #117, Fork B) and enforces `timeoutMs` and an optional
`maxRows` while it evaluates. Keep these differences in mind when swapping engines.
