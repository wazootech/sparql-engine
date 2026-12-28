import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { ScanEntry } from "@/evaluator/join-bindings.ts";
import {
  type JoinCostEstimator,
  patternVariableName,
} from "@/planner/join-cost-estimator.ts";
import type { PatternStats } from "@/planner/pattern-statistics.ts";

/**
 * nextPattern returns the index of the pattern that costs least to join next, by
 * a custom estimator.
 */
export function nextPattern(
  remaining: ScanEntry[],
  patternStats: PatternStats[],
  bindingCount: number,
  estimator: JoinCostEstimator,
  limits?: ExecutionLimits,
): number {
  let bestIndex = 0;
  let bestCost = Number.POSITIVE_INFINITY;
  for (let index = 0; index < remaining.length; index++) {
    const pattern = remaining[index]!;
    limits?.countWork(1);
    const cost = estimator.estimateJoinCost(
      patternVariableName(pattern.subject),
      patternVariableName(pattern.predicate),
      patternVariableName(pattern.object),
      pattern.candidates.length,
      bindingCount,
      patternStats[index],
    );
    if (cost < bestCost) {
      bestCost = cost;
      bestIndex = index;
    }
  }
  return bestIndex;
}
