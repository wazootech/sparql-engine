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
 * planJoins returns the patterns to join next, in the order that is expected to
 * build the fewest rows. It extends the best partial plans by one pattern at a
 * time, and keeps one order for each set of patterns. With `all` it plans every
 * join instead of the next few.
 */
export function planJoins(
  patterns: number[],
  sizes: JoinSizes,
  all = false,
  limits?: ExecutionLimits,
): number[] {
  const cheap = all ? null : withoutGrowth(patterns, sizes);
  if (cheap !== null) return [cheap];
  const length = all ? patterns.length : Math.min(patterns.length, JOINS_AHEAD);
  let plans: PartialPlan[] = [{ order: [], size: sizes.rowCount, built: 0 }];
  for (let step = 1; step <= length; step++) {
    limits?.check();
    const longer = new Map<string, PartialPlan>();
    // All orders of every pattern end with the same rows.
    const same = step === patterns.length;
    for (const { order, size, built } of plans) {
      for (const pattern of patterns) {
        if (order.includes(pattern)) continue;
        const extended = [...order, pattern];
        const set = extended
          .slice()
          .sort((left, right) => left - right)
          .join();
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
 * withoutGrowth returns the connected pattern that leaves the fewest rows, if it
 * adds none, or null. Such a join is a good next step whatever follows, and its
 * size is known from the real rows.
 */
function withoutGrowth(patterns: number[], sizes: JoinSizes): number | null {
  let best: number | null = null;
  let fewest = Number.POSITIVE_INFINITY;
  for (const pattern of patterns) {
    if (!sizes.connects(pattern)) continue;
    const size = sizes.grow(sizes.rowCount, [], pattern);
    if (size < fewest) {
      fewest = size;
      best = pattern;
    }
  }
  return fewest <= sizes.rowCount ? best : null;
}
