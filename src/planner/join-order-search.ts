import type { ScanEntry, TermBinding } from "@/evaluator/join.ts";
import type { PatternStats } from "@/planner/pattern-statistics.ts";

/**
 * DP_MAX_PATTERNS is the largest BGP the DP join-order search explores.
 * The subset DP costs 2^n states, each with up to n transitions, so 8
 * patterns means at most 256 states and ~1,024 transitions of pure
 * arithmetic — well under a millisecond, never a measurable fraction of the
 * joins it plans. Real-world BGPs (and the entire W3C suite) stay at or
 * below this; beyond it the greedy stepwise planner (planner pieces 1–2)
 * takes over, where its per-step choice is within noise of optimal for the
 * large shapes that hit the fallback.
 */
export const DP_MAX_PATTERNS = 8;

/**
 * EstimatedJoinState is the search's model of the solutions a partial plan
 * has produced, without materializing them:
 *
 *   - card — the estimated number of solution bindings the partial plan
 *     outputs (the next join's bindings count);
 *   - bound — the variables bound in at least one output binding (the next
 *     join's probeable pattern variables).
 *
 * The model is exact for the join semantics this engine uses: joining a
 * pattern probes the positional index once per (binding, candidate) pair, so
 * the estimated output cardinality equals the estimated join cost — no extra
 * state beyond card and bound is needed to score the next join.
 */
export interface EstimatedJoinState {
  card: number;
  bound: ReadonlySet<string>;
}

/**
 * boundVariables returns the variables bound in at least one binding — the
 * initial bound set of a BGP reorder, mirroring the greedy estimator's
 * "bound in the current bindings" check.
 */
export function boundVariables(bindings: TermBinding[]): Set<string> {
  const bound = new Set<string>();
  for (const binding of bindings) {
    for (const key of Object.keys(binding)) {
      bound.add(key);
    }
  }
  return bound;
}

/**
 * estimatedJoinCost scores joining one pattern after the given estimated
 * state, using the same formula as BaselineJoinCostEstimator over the
 * pattern's statistics: a bound pattern variable probes the index at
 * candidates ÷ distinct values for that variable; with no bound pattern
 * variable every binding iterates all candidates. A variable the statistics
 * carry no distinct count for contributes nothing (the same degradation the
 * estimator applies), so a plan never assumes selectivity the source did not
 * provide.
 */
export function estimatedJoinCost(
  entry: ScanEntry,
  stats: PatternStats,
  state: EstimatedJoinState,
): number {
  return joinCostOver(patternVariables(entry), stats, state);
}

/** joinCostOver is estimatedJoinCost for a pattern with the given variables. */
export function joinCostOver(
  names: string[],
  stats: PatternStats,
  state: EstimatedJoinState,
): number {
  if (state.card === 0) {
    return 0;
  }
  const candidates = stats.candidates;
  let mostSelectiveDistinct = Number.POSITIVE_INFINITY;
  for (const name of names) {
    if (!state.bound.has(name)) {
      continue;
    }
    const distinct = stats.distinctByVar[name];
    if (
      distinct !== undefined &&
      distinct > 0 &&
      distinct < mostSelectiveDistinct
    ) {
      mostSelectiveDistinct = distinct;
    }
  }
  if (mostSelectiveDistinct === Number.POSITIVE_INFINITY) {
    return state.card * candidates;
  }
  return state.card * Math.max(1, candidates / mostSelectiveDistinct);
}

/**
 * patternVariables returns the variables a pattern binds — the positions the
 * join extends with — for the search's bound-set tracking. Blank-node
 * positions act as query variables in the join but never as probeable
 * pattern variables in the cost model, mirroring the estimator.
 */
function patternVariables(entry: ScanEntry): string[] {
  const vars: string[] = [];
  for (const term of [entry.subject, entry.predicate, entry.object]) {
    if (term.termType === "Variable" && !vars.includes(term.value)) {
      vars.push(term.value);
    }
  }
  return vars;
}

/**
 * searchBestJoinOrder returns the join order (indices into the entries
 * array) minimizing the estimated total join work, or null when the BGP is
 * too large for the DP (see DP_MAX_PATTERNS) — the caller then falls back to
 * the greedy planner. The search is a subset DP over 2^n states: the state
 * for a set S of joined patterns carries the cheapest plan's estimated cost
 * (total work) and output state (card + bound), and the transition appends
 * each remaining pattern at its estimated marginal cost. Ties keep the
 * lowest-index pattern first, so the order is deterministic.
 *
 * The search is a plan search only — it never materializes bindings. The
 * winning order is then executed by the normal eager join loop, so the DP
 * changes only which order joins run in, never the result multiset
 * (SPARQL 1.1 §18.2.2: joins commute).
 *
 * The engine itself plans with planJoins now. This stays for code that imports it.
 */
export function searchBestJoinOrder(
  entries: ScanEntry[],
  statsList: PatternStats[],
  initialState: EstimatedJoinState,
): number[] | null {
  const n = entries.length;
  if (n === 0) {
    return [];
  }
  if (n > DP_MAX_PATTERNS) {
    return null;
  }
  const varLists = entries.map(patternVariables);
  const total = 1 << n;
  // cost[mask] is the cheapest plan's estimated total work; card[mask] the
  // same plan's estimated output cardinality; parent[mask] the last pattern
  // index of that plan (for reconstruction); bound[mask] its bound set.
  const cost = new Float64Array(total).fill(Number.POSITIVE_INFINITY);
  const card = new Float64Array(total);
  const parent = new Int8Array(total).fill(-1);
  const bound: (Set<string> | null)[] = new Array(total).fill(null);
  cost[0] = 0;
  card[0] = initialState.card;
  bound[0] = new Set(initialState.bound);
  for (let mask = 0; mask < total; mask++) {
    for (let index = 0; index < n; index++) {
      const bit = 1 << index;
      if (mask & bit) {
        continue;
      }
      const marginal = estimatedJoinCost(entries[index], statsList[index], {
        card: card[mask],
        bound: bound[mask]!,
      });
      const next = mask | bit;
      const candidate = cost[mask] + marginal;
      if (candidate < cost[next]) {
        cost[next] = candidate;
        card[next] = marginal;
        parent[next] = index;
        const nextBound = new Set(bound[mask]!);
        for (const variable of varLists[index]) {
          nextBound.add(variable);
        }
        bound[next] = nextBound;
      }
    }
  }
  const order: number[] = [];
  let mask = total - 1;
  while (mask !== 0) {
    const last = parent[mask];
    order.push(last);
    mask = mask & ~(1 << last);
  }
  return order.reverse();
}
