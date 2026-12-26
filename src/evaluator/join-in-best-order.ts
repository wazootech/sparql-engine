import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import { GroupJoin } from "@/evaluator/group-join.ts";
import type { ScanEntry, TermBinding } from "@/evaluator/join-bindings.ts";
import type { RdfQuad } from "@/parser/rdf-terms.ts";
import { patternRelation, rowsRelation } from "@/planner/join-relation.ts";
import { connectedGroups } from "@/planner/pattern-groups.ts";
import type { PlanGroup } from "@/planner/query-plan.ts";
import { buildQuadIndex, type QuadIndex } from "@/quad-index.ts";

/** SWITCH_FACTOR is how much smaller a join must be to leave a group for it. */
const SWITCH_FACTOR = 10;

/**
 * joinInBestOrder joins the rows with every pattern, in the order that is
 * expected to build the fewest rows.
 *
 * Patterns that share no variable multiply each other's rows, so each connected
 * group is joined on its own. The one with the smallest next join goes first, as
 * one group without rows means that there are none at all. They are combined at the
 * end, smallest first.
 */
export function joinInBestOrder(
  entries: ScanEntry[],
  bindings: TermBinding[],
  prebuiltIndex: QuadIndex | null,
  plan?: PlanGroup,
  limits?: ExecutionLimits,
): TermBinding[] {
  // Planning and joining use the same indexes, and patterns with the same
  // candidates share one.
  const byCandidates = new Map<RdfQuad[], QuadIndex>();
  const patterns = entries.map((entry) => {
    const { candidates } = entry;
    const index = byCandidates.get(candidates) ?? buildQuadIndex(candidates);
    byCandidates.set(candidates, index);
    return { entry, index, relation: patternRelation(entry, index, limits) };
  });
  const groups = connectedGroups(
    patterns.map(({ relation }) => relation.variables),
    rowsRelation(bindings).variables,
  ).map((members, position) => {
    const own = members.map((member) => patterns[member]!);
    const start: TermBinding = {};
    const rows: TermBinding[] = position === 0 ? bindings : [start];
    return new GroupJoin(own, rows, prebuiltIndex, plan, limits);
  });
  if (limits?.planOnly) {
    let size = 1;
    for (const group of groups
      .filter(({ done }) => !done)
      .sort((left, right) => left.nextSize() - right.nextSize())) {
      size = group.showOrder(size);
    }
    return bindings;
  }
  const empty =
    bindings.length === 0 || patterns.some(({ relation }) => !relation.size);
  let open = empty ? [] : groups.filter((group) => group.needsJoin);
  let current: GroupJoin | undefined;
  while (open.length > 0) {
    limits?.check();
    current = nextGroup(open, current);
    current.joinNext();
    if (current.rows.length === 0) break;
    open = open.filter((group) => group.needsJoin);
  }
  if (empty || current?.rows.length === 0) {
    for (const group of groups) group.skipRest();
    return [];
  }
  const start: TermBinding = {};
  let rows: TermBinding[] = [start];
  for (const group of groups.sort((left, right) => left.size - right.size)) {
    rows = group.pairWith(rows);
  }
  return rows;
}

/**
 * nextGroup returns the group to continue with: the current one, unless it is
 * finished or the next join of another is much smaller.
 */
function nextGroup(open: GroupJoin[], current?: GroupJoin): GroupJoin {
  if (open.length === 1) return open[0]!;
  const smallest = open.reduce((best, group) =>
    group.nextSize() < best.nextSize() ? group : best,
  );
  return current !== undefined &&
    current.needsJoin &&
    current.nextSize() <= SWITCH_FACTOR * smallest.nextSize()
    ? current
    : smallest;
}
