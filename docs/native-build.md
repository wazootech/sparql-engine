---
title: Native Build
layout: default
---

# Native Build

The CLI also compiles to a native binary with
[scriptc](https://www.npmjs.com/package/scriptc). This page explains what its
coverage report means. The build steps and the current numbers are in the
[root README](https://github.com/wazootech/sparql-engine/blob/main/README.md).

## The dynamic tier

Every statement compiles statically. The report also lists some statements in a
_dynamic tier_. They compile to native code too, but handle values whose type is
known only at runtime, so scriptc adds checks.

They sit at the edges of the engine: stores and terms that callers supply,
caught errors, and `AbortSignal` reasons. A new entry in the parse loop, a join
or expression evaluation would be a surprise worth a look.

`bun run native:coverage` fails on a blocker, or on a likely-hot function that
reads an untyped value. It accepts the rest of the dynamic tier.

## What the native build leaves out

[`cli/tsconfig.json`](https://github.com/wazootech/sparql-engine/blob/main/cli/tsconfig.json)
swaps the RDF/JS stream modules and the optional store statistics for
`.native.ts` stubs. The CLI needs neither: it reads quads directly, and the
planner has a fallback. So every statement of the CLI compiles, but not the
whole source tree.

## How the dynamic tier shrank

- [#248](https://github.com/wazootech/sparql-engine/pull/248) replaced
  `instanceof` checks with `kind` fields.
- [#249](https://github.com/wazootech/sparql-engine/pull/249) gave the code that
  reads bindings string types, which removed the string and number coercions.

The counts before and after, from 2026-11-05, are in
[#247](https://github.com/wazootech/sparql-engine/issues/247).

## Ideas not started

- **Cancellation calls** (`AbortController`, `AbortSignal`) are better fixed by
  scriptc typing those web APIs. A wrapper of our own would change how
  cancellation behaves only to improve a report.
- **Store and object creation in the CLI and the update path** may still have
  entries that are easy to type. Check the current report first:
  `npx scriptc@<version> coverage cli/node-main.ts --explain-dynamic`, with the
  version from `cli/native-coverage.ts`.
- **Loading data** is slower natively than with Bun.
  [#251](https://github.com/wazootech/sparql-engine/issues/251) tracks why.
