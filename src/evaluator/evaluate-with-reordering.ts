import type { RdfQuad, RdfSource, RdfTerm } from "@/parser/rdf-terms.ts";
import type { Triple } from "@/parser/sparql-parser.ts";
import type { QuadIndex } from "@/quad-store.ts";
import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import {
  type KnownSubjects,
  subjectsToRead,
} from "@/evaluator/known-subjects.ts";
import { scanEntries } from "@/evaluator/scan-entries.ts";
import { joinTriplePattern } from "@/evaluator/join.ts";
import type { TermBinding } from "@/evaluator/join.ts";
import {
  BaselineJoinCostEstimator,
  estimateBaselineJoinCost,
  patternVariableName,
} from "@/planner/join-cost-estimator.ts";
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
 * pattern with the lowest estimated cost against the current bindings. The
 * estimate needs the full current result set, so each join materializes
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
  known: KnownSubjects | null = null,
): Promise<TermBinding[]> {
  const group = limits?.plan ? new PlanGroup(limits.plan, bindings) : undefined;
  const subjects: (RdfTerm[] | null)[] = [];
  for (const pattern of triplePatterns) {
    subjects.push(await subjectsToRead(state, pattern, known, limits));
  }
  const remaining = await scanEntries(store, triplePatterns, limits, subjects);
  // Resolve each pattern's statistics once for this BGP (cached by the
  // per-query source by pattern signature), never inside the join loop.
  const perEntryStats = await Promise.all(
    remaining.map((entry) => stats.statsFor(store, entry)),
  );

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
    // Look up the chosen scan by signature after the greedy list shrinks.
    group?.scan(chosen, await stats.statsFor(store, chosen));
    if (limits?.planOnly && remaining.length === 0) break;
    result = joinTriplePattern(result, chosen, prebuiltIndex, null, limits);
    group?.joined(result.length);
  }
  return result;
}
