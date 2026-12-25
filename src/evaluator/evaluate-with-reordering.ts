import type { RdfQuad, RdfSource } from "@/parser/rdf-terms.ts";
import type { Triple } from "@/parser/sparql-parser.ts";
import type { QuadIndex } from "@/quad-store.ts";
import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import { scanEntries } from "@/evaluator/scan-entries.ts";
import { joinTriplePattern } from "@/evaluator/join.ts";
import type { ScanEntry, TermBinding } from "@/evaluator/join.ts";
import { readWithLookups } from "@/evaluator/read-with-lookups.ts";
import { canLookUp, startPatterns } from "@/evaluator/pattern-start.ts";
import {
  BaselineJoinCostEstimator,
  estimateBaselineJoinCost,
  patternVariableName,
} from "@/planner/join-cost-estimator.ts";
import { fallbackStats } from "@/planner/fallback-stats.ts";
import type { PatternStatistics } from "@/planner/pattern-statistics.ts";
import {
  boundVariables,
  DP_MAX_PATTERNS,
  searchBestJoinOrder,
} from "@/planner/join-order-search.ts";
import { PlanGroup } from "@/planner/query-plan.ts";
import type { BgpState } from "@/evaluator/evaluate-group.ts";

/**
 * evaluateWithReordering scans every pattern once, then greedily joins the
 * pattern with the lowest estimated cost against the current bindings. If the
 * store can look up terms and a pattern is long, readWithLookups reads only the
 * part of it that can join. The estimate needs the full current result set, so each join materializes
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
): Promise<TermBinding[]> {
  const group = limits?.plan ? new PlanGroup(limits.plan, bindings) : undefined;
  // A plan lists the full size of every pattern, so explain reads them all.
  // With `analyze` it does what execute does.
  const lookUp =
    (limits?.plan === undefined || limits.plan.work !== undefined) &&
    state.estimator.estimatorKind === "baseline" &&
    canLookUp(store);
  let remaining: ScanEntry[];
  let narrowed = false;
  if (lookUp) {
    const long = state.longPattern;
    const starts = await startPatterns(store, triplePatterns, long, limits);
    narrowed = starts.some(({ entry }) => entry === null);
    const read = await readWithLookups(store, starts, bindings, limits);
    if (read === null) return [];
    remaining = read;
  } else {
    remaining = await scanEntries(store, triplePatterns, limits);
  }
  // Resolve each pattern's statistics once for this BGP (cached by the
  // per-query source by pattern signature), never inside the join loop. The
  // store's own numbers don't fit a pattern of which only a part was read.
  const perEntryStats = narrowed
    ? remaining.map(fallbackStats)
    : await Promise.all(remaining.map((entry) => stats.statsFor(store, entry)));

  let result: TermBinding[] = bindings;
  // The default estimator's costs are exactly the join-order search's
  // estimated model (planner piece 3, issue #130), so for small BGPs a
  // subset DP replaces the greedy stepwise choice with the globally
  // optimal order under that model. An injected custom estimator keeps
  // the greedy loop, which consults it per step with the real bindings.
  // A kind-tagged estimator narrows to its concrete class via the tag (the
  // estimatorKind field is the source of truth), so the DP path and the
  // greedy baseline path both call through a declared type instead of a
  // dynamic class cast/protocol fallback (issue #247).
  const baselineEstimator =
    state.estimator.estimatorKind === "baseline"
      ? (state.estimator as BaselineJoinCostEstimator)
      : null;
  if (baselineEstimator !== null && remaining.length <= DP_MAX_PATTERNS) {
    const order = searchBestJoinOrder(remaining, perEntryStats, {
      card: result.length,
      bound: boundVariables(result),
    });
    if (order !== null) {
      for (const index of order) {
        limits?.check();
        group?.scan(remaining[index], perEntryStats[index]);
        if (limits?.planOnly) continue;
        result = joinTriplePattern(
          result,
          remaining[index],
          prebuiltIndex,
          null,
          limits,
        );
        group?.joined(result.length);
      }
      return result;
    }
  }
  while (remaining.length > 0) {
    // Per-join cancellation checkpoint (issue #122): the greedy reorder
    // loop checks once per joined pattern.
    limits?.check();
    let bestIndex = 0;
    let bestCost = Number.POSITIVE_INFINITY;
    for (let index = 0; index < remaining.length; index++) {
      const pattern = remaining[index];
      limits?.countWork(result.length);
      const cost =
        baselineEstimator !== null
          ? estimateBaselineJoinCost(
              patternVariableName(pattern.subject),
              patternVariableName(pattern.predicate),
              patternVariableName(pattern.object),
              pattern.candidates.length,
              result,
              perEntryStats[index],
            )
          : state.estimator.estimateJoinCost(
              // Custom estimator: the interface call is statically dispatched
              // once the baseline arm is excluded by the kind tag.
              patternVariableName(pattern.subject),
              patternVariableName(pattern.predicate),
              patternVariableName(pattern.object),
              pattern.candidates.length,
              result.length,
              perEntryStats[index],
            );
      if (cost < bestCost) {
        bestCost = cost;
        bestIndex = index;
      }
    }
    const [chosen] = remaining.splice(bestIndex, 1);
    const [chosenStats] = perEntryStats.splice(bestIndex, 1);
    group?.scan(chosen, chosenStats);
    if (limits?.planOnly && remaining.length === 0) break;
    result = joinTriplePattern(result, chosen, prebuiltIndex, null, limits);
    group?.joined(result.length);
  }
  return result;
}
