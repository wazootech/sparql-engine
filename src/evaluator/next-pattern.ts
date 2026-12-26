import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { ScanEntry, TermBinding } from "@/evaluator/join-bindings.ts";
import {
  estimateBaselineJoinCost,
  type JoinCostEstimator,
  patternVariableName,
} from "@/planner/join-cost-estimator.ts";
import { boundVariables } from "@/planner/join-order-search.ts";
import type { PatternStats } from "@/planner/pattern-statistics.ts";
import { addVariables } from "@/planner/query-plan.ts";

/**
 * nextPattern returns the index of the pattern to join next: the one with the
 * lowest estimated cost.
 *
 * With the default estimator it takes only patterns that share a variable with
 * the bindings, while there are any, or that match one quad at most. Any other
 * pattern gives every combination of its rows and the bindings. That can look
 * cheap now, but every later join then works on the product.
 */
export function nextPattern(
  remaining: ScanEntry[],
  patternStats: PatternStats[],
  bindings: TermBinding[],
  estimator: JoinCostEstimator,
  limits?: ExecutionLimits,
): number {
  const isBaseline = estimator.estimatorKind === "baseline";
  const bound = isBaseline ? boundVariables(bindings) : new Set<string>();
  const connected = remaining.map((pattern) => sharesOne(pattern, bound));
  const onlyConnected = connected.includes(true);
  let bestIndex = 0;
  let bestCost = Number.POSITIVE_INFINITY;
  for (let index = 0; index < remaining.length; index++) {
    const pattern = remaining[index];
    const matches = pattern.candidates.length;
    if (onlyConnected && !connected[index] && matches > 1) continue;
    limits?.countWork(bindings.length);
    const subject = patternVariableName(pattern.subject);
    const predicate = patternVariableName(pattern.predicate);
    const object = patternVariableName(pattern.object);
    const stats = patternStats[index];
    const cost = isBaseline
      ? estimateBaselineJoinCost(
          subject,
          predicate,
          object,
          matches,
          bindings,
          stats,
        )
      : estimator.estimateJoinCost(
          subject,
          predicate,
          object,
          matches,
          bindings.length,
          stats,
        );
    if (cost < bestCost) {
      bestCost = cost;
      bestIndex = index;
    }
  }
  return bestIndex;
}

/** sharesOne tells whether a pattern has one of the `bound` variables. */
function sharesOne(pattern: ScanEntry, bound: Set<string>): boolean {
  const names = new Set<string>();
  addVariables(pattern.subject, names);
  addVariables(pattern.predicate, names);
  addVariables(pattern.object, names);
  return [...names].some((name) => bound.has(name));
}
