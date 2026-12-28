import type { RdfQuad, RdfSource } from "@/parser/rdf-terms.ts";
import type { Triple } from "@/parser/sparql-parser.ts";
import type { QuadIndex } from "@/quad-store.ts";
import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import { scanEntries } from "@/evaluator/scan-entries.ts";
import { joinTriplePattern } from "@/evaluator/join.ts";
import type { TermBinding } from "@/evaluator/join.ts";
import { joinInBestOrder } from "@/evaluator/join-in-best-order.ts";
import { nextPattern } from "@/evaluator/next-pattern.ts";
import { canLookUp } from "@/evaluator/pattern-start.ts";
import { readWithLookups } from "@/evaluator/read-with-lookups.ts";
import type { SolutionTerms } from "@/evaluator/solution-terms.ts";
import type { PatternStatistics } from "@/planner/pattern-statistics.ts";
import { PlanGroup } from "@/planner/query-plan.ts";
import type { BgpState } from "@/evaluator/evaluate-group.ts";

/**
 * looksUp tells whether a block reads only the part of a long pattern that can join.
 * A plan lists the full size of every pattern, so explain reads them all. With
 * `analyze` it does what execute does.
 */
export function looksUp(
  state: BgpState,
  store: RdfSource<RdfQuad>,
  limits?: ExecutionLimits,
): boolean {
  return (
    state.reorderPatterns &&
    state.estimator.estimatorKind === "baseline" &&
    (limits?.plan === undefined || limits.plan.work !== undefined) &&
    canLookUp(store)
  );
}

/**
 * evaluateWithReordering scans every pattern once, then joins them in the order
 * that joinInBestOrder plans, or that a custom estimator picks step by step. If the
 * store can look up terms and a pattern is long, readWithLookups reads only the
 * part of it that can join. Both need the full current result set, so each join
 * materializes
 * here (the reordered path stays eager; the lazy chain applies to the
 * written-order path).
 * (Prior art: greedy selectivity-based BGP reordering and cost-based
 * join ordering — see BgpEvaluatorOptions.reorderPatterns:
 * {@link https://doi.org/10.1145/1367497.1367578 Stocker et al., "SPARQL Basic Graph Pattern Optimization Using Selectivity Estimation," WWW '08, ACM, 2008, pp. 595–604};
 * {@link https://doi.org/10.1145/582095.582099 Selinger et al., "Access Path Selection in a Relational Database Management System," SIGMOD '79, pp. 23–34}.)
 */
export async function evaluateWithReordering(
  state: BgpState,
  triplePatterns: Triple[],
  bindings: TermBinding[],
  store: RdfSource<RdfQuad>,
  prebuiltIndex: QuadIndex | null,
  stats: PatternStatistics,
  limits?: ExecutionLimits,
  outer: SolutionTerms | null = null,
): Promise<TermBinding[]> {
  const group = limits?.plan ? new PlanGroup(limits.plan, bindings) : undefined;
  if (state.estimator.estimatorKind === "baseline") {
    if (!looksUp(state, store, limits)) {
      const entries = await scanEntries(store, triplePatterns, limits);
      return joinInBestOrder(entries, bindings, prebuiltIndex, group, limits);
    }
    const entries = await readWithLookups(
      store,
      triplePatterns,
      bindings,
      state.longPattern,
      limits,
      outer,
    );
    // The index of the whole store has the quads that `outer` left out.
    const index = outer === null ? prebuiltIndex : null;
    return joinInBestOrder(entries, bindings, index, group, limits);
  }
  const remaining = await scanEntries(store, triplePatterns, limits);
  // A custom estimator is asked for the cost of each next join.
  const perEntryStats = await Promise.all(
    remaining.map((entry) => stats.statsFor(store, entry)),
  );
  let result: TermBinding[] = bindings;
  while (remaining.length > 0) {
    // Per-join cancellation checkpoint (issue #122): the greedy reorder
    // loop checks once per joined pattern.
    limits?.check();
    const bestIndex = nextPattern(
      remaining,
      perEntryStats,
      result.length,
      state.estimator,
      limits,
    );
    const [chosen] = remaining.splice(bestIndex, 1);
    perEntryStats.splice(bestIndex, 1);
    // Look up the chosen scan by signature after the greedy list shrinks.
    group?.scan(chosen, await stats.statsFor(store, chosen));
    if (limits?.planOnly && remaining.length === 0) break;
    result = joinTriplePattern(result, chosen, prebuiltIndex, null, limits);
    group?.joined(result.length);
  }
  return result;
}
