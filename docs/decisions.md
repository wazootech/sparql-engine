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

## 2026-12-27: look up the terms of the solutions before OPTIONAL and UNION

In review ([#444](https://github.com/wazootech/sparql-engine/pull/444)), for
[#439](https://github.com/wazootech/sparql-engine/issues/439). `OPTIONAL`, `UNION` and
nested groups are evaluated on their own, so they read every fact of a long pattern.

1. **One read for each known subject, up to 128.** Dropped: a list of 100 took 101 D1
   queries instead of 3, also in small worlds.
1. **Give the known terms to the lookups of #446.** Patterns under 1,000 quads read what
   they read before. For a list of 100 among 95,000 names, local D1 takes 3 queries and
   1,501 rows instead of 97 and 95,213.
1. **Skip the first page, and look known subjects up directly.** Not built. It saves a
   request on long patterns. But short ones would then cost more than on `main`, as D1
   reads two rows or more for each fact that it looks up.

1. **List the known terms of each variable, however many.** Dropped: review found that ten
   `OPTIONAL`s after 60,000 solutions took twice the time. Now it lists them only for a
   long pattern, and stops at 5,000.

What gets worse:

- **More store reads,** as a lookup is a read of its own: one for each long pattern with
  `matchAny()`, and one for each term in a `MemoryStore`.
- **Rounds and quads when almost half of a pattern is needed,** for each `OPTIONAL` in
  turn, as they run one after another. Review built the worst case we know: 5,000 known
  subjects and patterns of 5,500 quads. One `OPTIONAL` takes 15 rounds instead of 11, and
  eleven take 115 instead of 71 and read 40% more quads. 1,201 random queries took 5,066
  rounds instead of 7,071.
- **Rows on D1,** as each fact that is looked up costs several
  ([worlds-sdk-ts#506](https://github.com/wazootech/worlds-sdk-ts/issues/506)). A list of
  4,000 among 9,600 names reads 24,001 instead of 13,602, in 13 queries instead of 15.

## 2026-12-27: walk a path over the quads it already read

Kept, for part of [#440](https://github.com/wazootech/sparql-engine/issues/440). A
path between two variables read the whole graph to find its nodes, and then asked the
store again for each step from each node. This also happened when an earlier pattern
had found one end, as in `?t :name "x" . ?s :partOf+ ?t`. Each step now looks in an
index of the quads from that first read.

"Path to a known end" went from 304,513 store reads to 2. No scorecard count got worse.

What stays: such a path still reads the whole graph and builds a row for every pair,
so it can still pass `maxRows`. Starting from the values that an end already has would
fix that. A trial of it, for at most 16 values, read 79 D1 rows instead of 13,999, but
made 19 requests in a row instead of 15. It needs a rule for when that is cheaper.

## 2026-12-26: plan joins from how often each value occurs

Kept, for [#452](https://github.com/wazootech/sparql-engine/issues/452) and
[#454](https://github.com/wazootech/sparql-engine/issues/454). Until now we compared
planners with each other. This time we computed the best of all orders for each join,
by the exact size of every set of its patterns, and compared every idea with that.

Rows built, as a multiple of the best order, over random joins of 5 to 11 patterns.
The first four ran on 142 joins and the last on 336, with evenly spread, uneven and
clustered links:

| Planner                                                   | Typical | Worst |
| --------------------------------------------------------- | ------: | ----: |
| `main`: averages; all orders up to 8 patterns, then steps |    1.35 |    73 |
| The same, but no patterns that share nothing (#453)       |    1.33 |    73 |
| Averages, all orders for every length                     |    1.21 |    21 |
| Value counts, all orders                                  |    1.03 |     2 |
| Value counts, and plan again after each join              |    1.02 |     2 |

- **Kept:** the last one, with groups joined apart (below). On 74 other joins the
  finished engine built 0.99 times the rows of the best single order, typically, and
  `main` 1.26.
- **Only patterns that share a variable (#453):** replaced. It hid one symptom. The
  cause was the estimate, and one join got worse, from 21,257 rows to 126,262. That
  one now builds 11.
- **Value counts without planning again:** one join of 336 still built 217 rows
  instead of 12, because two variables depended on each other. Planning again only
  after a wrong estimate missed it too.
- **Take any cheap step without a plan:** dropped. It indexed up to 22% fewer quads,
  but some joins built 8 to 43 times the best. A step that adds no rows is safe.
- **Look only 3 joins ahead:** up to 12 times the best. Eight was as good as all.
- **One order for patterns that share nothing:** dropped. Review found a join of 14
  patterns with 103 times the rows of `main`. Finishing one group before the next was
  worse still, as the rows of groups multiply in any order. Now each group is joined
  apart, and they are combined at the end.
- **Counting each value for each set of patterns:** dropped. Review found that a
  star of 12 patterns took 3 times as long as on `main`. Values that occur equally
  often everywhere are now counted as one, and it takes less than half as long.
- **What it costs:** a second index on long patterns when few rows need them. Two
  joins of a large project take up to 2.0 and 2.5 times as long, up to 33 ms more. A join
  with `EXISTS` can need 1.7 times the `maxRows`. Over the scorecard, queries take 16
  to 23% less time than on `main`.
- **What stays unsolved:** variables that depend on each other. Of 1,215 joins built
  to break it, 42 built more rows than on `main` and 709 fewer. 95 passed a limit of
  150,000 rows only on `main`, none only here. The worst known is 617 rows instead of
  102, where `main` happened to start with the group that has none.
- **Stay with a group unless another is 10 times cheaper:** dropped. It kept "chain
  of 10" at 84 rows, but review found 2,152 rows instead of 102. Now the group with
  the fewest rows built after its next join goes on, so an empty group is found
  before a busy one costs much. "Chain of 10" builds 95 rows, and 87 on `main`.

**Left:** dropping facts that can't join before joining would build 12% fewer rows
than even the best order, typically. #446 does part of that while it reads.

**Learned:** measure the distance to the best possible result, not to the last
version. `join-in-best-order.test.ts` does so in CI. Then let someone else try to
break it: random joins like the ones used while building showed neither the slow star
nor the 103 times.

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
1. **Collect only the terms each variable can have, and join nothing early.** Kept.
   It builds no rows, so it can't multiply them.
1. **Choose lookups by a fixed cost, one read at a time.** Dropped. An object counted
   as ten subjects. Ten patterns that needed the same large group read it seven
   times: 144,924 quads instead of 20,916. Twelve lookups that `main` starts together
   took 37 rounds of requests instead of 3.
1. **Pause the reads, and let what they gave decide.** In review. A read stops after
   1,000 quads and can go on. The quads so far show whether a lookup would read less.
   No term is asked for twice, so a join reads at most three times the quads of its
   patterns, whatever the data. Reads that don't need each other start together.
1. **Read in rounds, and plan again when all reads of a round ended.** Dropped. One
   lookup of many pages held up every other pattern. A chain of 8 patterns with
   20,000 quads each took 66 rounds instead of 20. Now the join plans again after
   each page, so no read waits for one that it doesn't need: 23 rounds.

The scorecard now counts rounds too, for a store that answers all open requests at
once. Four of its 59 cases stay worse than on `main`:

- "A team of 1001" reads 1,040 quads instead of 1,021.
- "Ten steps of one thing", "dense chain of 8" and "chain of 6 from one" take two
  rounds more. The first took 10 instead of 2 before patterns that wait for long
  began to read on.

On D1, looking up a fact reads about twice as many rows as scanning it, so a group
with half of all facts can cost more than a full read there. With 40% it already
costs a quarter less.

Lookups change the order of the joins, so they exposed weak spots in the planner.
[#455](https://github.com/wazootech/sparql-engine/pull/455) fixed those.

What stays worse: more, smaller requests, and up to 1,000 extra quads for each
pattern whose stream can't pause. Twelve long patterns that lookups can't help take
1.4 to 1.9 times as long, though they read the same quads.

**Learned:** an average hides uneven data, so a limit has to hold on real counts.
Test with one large group among many small ones. When a case gets slow, find out
why before tuning a constant. Find a limit that can be proved, and count waiting as
well as reading.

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
