import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { ScanEntry, TermBinding } from "@/evaluator/join-bindings.ts";
import { joinTriplePattern } from "@/evaluator/join-triple-pattern.ts";
import { JoinSizes } from "@/planner/join-sizes.ts";
import { planJoins } from "@/planner/plan-joins.ts";
import type { PlanGroup } from "@/planner/query-plan.ts";
import type { RdfQuad } from "@/parser/rdf-terms.ts";
import { buildQuadIndex, type QuadIndex } from "@/quad-index.ts";

/**
 * joinInBestOrder joins the rows with every pattern, in the order that is
 * expected to build the fewest rows. After each join it plans the rest again
 * from the real rows, as an estimate can't see how variables depend on each
 * other.
 */
export function joinInBestOrder(
  entries: ScanEntry[],
  bindings: TermBinding[],
  prebuiltIndex: QuadIndex | null,
  group?: PlanGroup,
  limits?: ExecutionLimits,
): TermBinding[] {
  // Planning and joining use the same indexes, and patterns with the same
  // candidates share one.
  const byCandidates = new Map<RdfQuad[], QuadIndex>();
  const indexes = entries.map(({ candidates }) => {
    const index = byCandidates.get(candidates) ?? buildQuadIndex(candidates);
    byCandidates.set(candidates, index);
    return index;
  });
  const sizes = new JoinSizes(entries, indexes, bindings, limits);
  if (limits?.planOnly) {
    showOrder(entries, sizes, group, limits);
    return bindings;
  }
  let rows = bindings;
  const left = entries.map((_, index) => index);
  while (left.length > 0) {
    limits?.check();
    // Without rows, nothing that follows can build any.
    const next =
      left.length > 1 && rows.length > 0
        ? planJoins(left, sizes, false, limits)[0]!
        : left[0]!;
    left.splice(left.indexOf(next), 1);
    const entry = entries[next]!;
    group?.planned(entry, sizes.grow(rows.length, [], next));
    const index = prebuiltIndex ?? indexes[next];
    rows = joinTriplePattern(rows, entry, index, null, limits);
    group?.joined(rows.length);
    // The last join needs no plan, only an estimate when explaining.
    if (left.length > 1 || group) sizes.startFrom(rows);
  }
  return rows;
}

/** showOrder records the order that estimates alone give, and joins nothing. */
function showOrder(
  entries: ScanEntry[],
  sizes: JoinSizes,
  group?: PlanGroup,
  limits?: ExecutionLimits,
): void {
  const patterns = entries.map((_, index) => index);
  const joined: number[] = [];
  let size = sizes.rowCount;
  for (const next of planJoins(patterns, sizes, true, limits)) {
    size = sizes.grow(size, joined, next);
    joined.push(next);
    group?.planned(entries[next]!, size);
  }
}
