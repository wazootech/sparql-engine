import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { JoinSizes } from "@/planner/join-sizes.ts";

/**
 * PLANS_KEPT is how many sets of joined patterns the search extends at each
 * length. For joins of 12 to 20 patterns, keeping 1,500 found plans that build 2%
 * fewer rows on average.
 */
const PLANS_KEPT = 16;

/**
 * JOINS_AHEAD is how many joins the search looks ahead. The rest is planned again
 * after each join, and looking further built no fewer rows in 335 random joins of
 * up to 11 patterns. Looking 3 ahead built up to 12 times more.
 */
const JOINS_AHEAD = 8;

/** PartialPlan is an order for some of the patterns. */
interface PartialPlan {
  order: number[];
  /** size is the estimated number of rows after its last join. */
  size: number;
  /** built is the estimated number of rows that all its joins build. */
  built: number;
}

/**
 * nextJoins returns the patterns to join before planning again, in order: those
 * that can add no rows, or else the first of the best plan.
 */
export function nextJoins(
  patterns: number[],
  sizes: JoinSizes,
  limits?: ExecutionLimits,
): number[] {
  const safe = withoutGrowth(patterns, sizes);
  if (safe.length > 0) return safe;
  return searchOrder(patterns, sizes, JOINS_AHEAD, limits).slice(0, 1);
}

/**
 * searchOrder returns the first `length` patterns of the order that is expected to
 * build the fewest rows. It extends the best partial plans by one pattern at a
 * time, and keeps one order for each set of patterns.
 */
export function searchOrder(
  patterns: number[],
  sizes: JoinSizes,
  length: number,
  limits?: ExecutionLimits,
): number[] {
  let plans: PartialPlan[] = [{ order: [], size: sizes.rowCount, built: 0 }];
  for (let step = 1; step <= Math.min(length, patterns.length); step++) {
    limits?.check();
    const longer = new Map<string, PartialPlan>();
    // All orders of every pattern end with the same rows.
    const same = step === patterns.length;
    for (const { order, size, built } of plans) {
      for (const pattern of patterns) {
        if (order.includes(pattern)) continue;
        const extended = [...order, pattern];
        const set = [...extended].sort((left, right) => left - right).join();
        const known = longer.get(set);
        const next =
          known?.size ?? (same ? 0 : sizes.grow(size, order, pattern));
        if (known === undefined || built + next < known.built) {
          longer.set(set, { order: extended, size: next, built: built + next });
        }
      }
    }
    plans = [...longer.values()]
      .sort((left, right) => left.built - right.built)
      .slice(0, PLANS_KEPT);
  }
  return plans[0]!.order;
}

/**
 * withoutGrowth returns patterns that add no rows, the one that leaves the fewest
 * first. Such a join is a good next step whatever follows. If no row can join with
 * two quads of that one, all others like it follow, as they can't add rows either.
 */
function withoutGrowth(patterns: number[], sizes: JoinSizes): number[] {
  const close = patterns
    .filter((pattern) => sizes.isCloseTo(pattern))
    .map((pattern) => ({
      pattern,
      size: sizes.grow(sizes.rowCount, [], pattern),
    }))
    .sort((left, right) => left.size - right.size);
  const first = close[0];
  if (first === undefined || first.size > sizes.rowCount) return [];
  if (first.size === 0 || !sizes.hasOneEach(first.pattern)) {
    return [first.pattern];
  }
  return close
    .map(({ pattern }) => pattern)
    .filter((pattern) => sizes.hasOneEach(pattern));
}
