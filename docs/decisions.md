---
title: Decision Log
layout: default
---

# Decision Log

What we tried in join planning and store reads, what it gave, and why we kept or
dropped it. Read this before changing either, and add an entry when you try
something, also when it fails. Newest first.

Each entry says what was tried, the numbers with the commit or pull request they
come from, and the outcome. Numbers here are a record of that moment; the current
ones are in `bench/scorecard.json`.

## Open: how to choose join strategies

[#217](https://github.com/wazootech/sparql-engine/issues/217) asks whether to
improve the statistics or move to worst-case optimal joins, to be decided by
benchmark. The benchmark
([#200](https://github.com/wazootech/sparql-engine/issues/200)) doesn't exist yet,
so nothing is decided.

## 2026-12-25: don't pair patterns that share no variable

Kept, for [#452](https://github.com/wazootech/sparql-engine/issues/452). With more
than eight patterns the planner took the cheapest one, even if it shared no
variable with the rows so far. That multiplies rows, and the smaller the inputs,
the cheaper it looks. One join of 11 patterns over 1,278 facts built 418,780 rows;
now it builds 61. The lookups of #446 shrink the inputs, so they would have brought
this to large worlds too.

- **Only patterns that share a variable:** made some small joins worse, such as
  4 rows to 2,528, because a pattern with one match is a good start.
- **Those, and patterns with one match at most:** kept. Of 624 random joins of 9
  to 12 patterns, 6 built over 1.5 times fewer rows and 2 over 1.5 times more. One
  failed only with the rule, at a limit of 200,000 rows, and one only without it.
- **What got worse:** one join of nine patterns went from 21,257 rows to 126,262. A
  product of two small inputs can be the better start. In six more worlds of that
  kind, two took fewer rows, two more, and two the same.

It didn't help one chain of 10 patterns in 48 generated worlds: 15 finish with or
without the rule. The estimates are the cause there, which belongs in #217.

**Learned:** test small worlds too. A small input is where a bad order looks cheap.

## 2026-12-25: keep statistics with their pattern

Kept. With more than eight patterns the planner takes one at a time, but it left
the statistics of the patterns it took in the list. Every later choice then used
the numbers of another pattern. Of 150 random joins of 9 or 10 patterns, the fix
made 94 build fewer rows, often a thousand times fewer, and 10 build more: a good
estimate can still be wrong.

**Learned:** the scorecard needs blocks of more than eight patterns too, because
they take another path through the planner.

## 2026-12-25: judge changes by counts on a fixed scorecard

- **Why:** #413, #417 and #420 each solved one problem and added a cost somewhere
  else, and reviewers had to find those costs by hand. `bench:check` times four
  queries in memory, where extra reads hardly show.
- **Decision:** `bun run scorecard` counts store reads, quads read and rows built
  for a fixed set of queries. CI fails when any count changes.

## 2026-12-25: look up join terms instead of reading long patterns (not merged)

[#446](https://github.com/wazootech/sparql-engine/pull/446), for
[#411](https://github.com/wazootech/sparql-engine/issues/411). A join reads every
fact of each pattern, however few it needs.

1. **Join short patterns first, then look up the rest.** Dropped: it multiplied
   rows. A query for friends in the same city went from about 40 ms to 690 ms, and
   failed at a `maxRows` of 50,000 where `main` needs under 6,000.
1. **Do the same, but stop when an estimate says that rows would multiply.**
   Dropped: the estimate used the average group, so one large city among many
   small ones still broke it. A query that takes 83 ms on `main` ran into a 30
   second timeout.
1. **Collect only the terms each variable can have, and join nothing early.** In
   review.

**Learned:** an average hides uneven data, so a limit has to hold on real counts.
Test with one large group among many small ones.

## 2026-12-24: let the store say whether narrow reads are cheap

[#437](https://github.com/wazootech/sparql-engine/pull/437) adds the optional
`readsNarrowly()`. Kept. Only the store knows its indexes, and whatever the engine
reads before it gives up is added to the full read.

## 2026-12-24: read only what EXISTS needs

[#420](https://github.com/wazootech/sparql-engine/pull/420). Kept, but it needed
#437 and new D1 indexes before a release. Without those indexes, `EXISTS` with
eight common types read 168,006 D1 rows instead of 16,007.

**Learned:** fewer quads for the engine can mean more rows for the database.
Measure on D1 too, until
[worlds-sdk-ts#507](https://github.com/wazootech/worlds-sdk-ts/issues/507) does it in CI.

## 2026-12-24: a missing graph has no solutions

[#417](https://github.com/wazootech/sparql-engine/pull/417). Kept, because the old
answers were wrong. Checking that a large graph exists now reads up to a page on
D1 ([#438](https://github.com/wazootech/sparql-engine/issues/438)).

## 2026-12-24: start every group in EXISTS from the outer solution

[#413](https://github.com/wazootech/sparql-engine/pull/413). Kept, because the old
answers were wrong. Some large bodies became 2 to 12 times slower
([#436](https://github.com/wazootech/sparql-engine/issues/436)).

## 2026-08-15: search all join orders for small blocks

[#136](https://github.com/wazootech/sparql-engine/pull/136). Kept. For up to eight
patterns the planner tries every order with the same cost formula, instead of
taking the cheapest next step. On its benchmark that took 62 ms instead of 125 ms.
Larger blocks, and custom estimators, still go step by step.
