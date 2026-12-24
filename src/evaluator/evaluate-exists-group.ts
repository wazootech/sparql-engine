import type { Pattern } from "@/parser/sparql-parser.ts";
import type { ExistsScope } from "@/evaluator/exists-scope.ts";
import { innerJoin } from "@/evaluator/join.ts";
import type { TermBinding } from "@/evaluator/join.ts";
import type { BgpState } from "@/evaluator/evaluate-group.ts";
import { evaluateExistsPattern } from "@/evaluator/evaluate-exists-pattern.ts";
import { filterIsReady } from "@/evaluator/exists-filters.ts";
import { isJoin, joinsFrom, withSeeds } from "@/evaluator/exists-seeds.ts";

/**
 * evaluateExistsScoped runs an EXISTS probe against an already
 * graph-scoped candidate set, skipping the per-call snapshot filter. The
 * recursive hooks (nested EXISTS/NOT EXISTS and subqueries inside EXISTS)
 * call this with the enclosing call's candidates, so nesting costs only
 * the extra probe work — not another O(snapshot) filter per probe.
 */
export function evaluateExistsScoped(
  state: BgpState,
  pattern: Pattern,
  solution: TermBinding,
  scope: ExistsScope,
): boolean {
  const probe: ExistsScope = { ...scope, solution, replaced: {} };
  return (
    evaluateExistsGroup(state, groupPatterns(pattern), [solution], probe)
      .length > 0
  );
}

/**
 * evaluateExistsGroup threads solutions through a pattern list with the
 * synchronous exists evaluator, mirroring evaluateGroup for the pattern
 * forms the W3C EXISTS surface exercises (BGP, FILTER, GRAPH, BIND,
 * VALUES, OPTIONAL, MINUS, UNION, property paths, and nested EXISTS —
 * all over the graph-scoped candidate set, reusing the same join.ts
 * primitives as the main path). Every pattern form the grammar allows
 * inside a group — including subqueries — evaluates here.
 *
 * siblings are the solutions that a nested group is joined with afterwards. The
 * result may leave out rows that are compatible with none of them.
 */
export function evaluateExistsGroup(
  state: BgpState,
  patterns: Pattern[],
  bindings: TermBinding[],
  scope: ExistsScope,
  siblings: TermBinding[] = [],
): TermBinding[] {
  // The synchronous EXISTS path stays eager (the decided sync-hook
  // contract): every pattern form returns a materialized array, including
  // the join generators collected at each pattern's return.
  const others = patterns.filter((pattern) => pattern.type !== "filter");
  // A FILTER applies to its whole group, wherever it is written (SPARQL 1.1
  // §5.2.2), so it waits until the rest of the group cannot change its result.
  let waiting: Pattern[] = patterns.filter(
    (pattern) => pattern.type === "filter",
  );
  let rows = bindings;
  for (let index = 0; index <= others.length; index++) {
    const later: Pattern[] = [];
    for (const filter of waiting) {
      if (
        index === others.length ||
        (filter.type === "filter" &&
          filterIsReady(filter.expression, rows, scope.limits))
      ) {
        rows = evaluateExistsPattern(state, filter, rows, scope);
      } else {
        later.push(filter);
      }
    }
    waiting = later;
    if (index === others.length || rows.length === 0) {
      return rows;
    }
    const startsJoins =
      isJoin(others[index]) && (index === 0 || !isJoin(others[index - 1]));
    if (startsJoins && siblings.length > 0) {
      rows = withSeeds(rows, joinsFrom(others, index), siblings, scope);
    }
    rows = evaluateExistsPattern(state, others[index], rows, scope);
  }
  return rows;
}

/**
 * evaluateNestedGroup evaluates a nested group on its own. Like every group
 * inside EXISTS it starts from the outer solution, as `ContextSolution` does in
 * the SPARQL 1.2 draft (§18.3.2.7), and does not see what its siblings bind.
 */
export function evaluateNestedGroup(
  state: BgpState,
  patterns: Pattern[],
  siblings: TermBinding[],
  scope: ExistsScope,
): TermBinding[] {
  return evaluateExistsGroup(
    state,
    patterns,
    [scope.solution],
    scope,
    siblings,
  );
}

/** joinNestedGroup joins solutions with those of a nested group. */
export function joinNestedGroup(
  state: BgpState,
  patterns: Pattern[],
  bindings: TermBinding[],
  scope: ExistsScope,
): TermBinding[] {
  // A group of only joins gives the same rows from the incoming solutions.
  if (patterns.every(isJoin)) {
    return evaluateExistsGroup(state, patterns, bindings, scope);
  }
  return innerJoin(
    bindings,
    evaluateNestedGroup(state, patterns, bindings, scope),
    scope.limits,
  ) as unknown as TermBinding[];
}

/** groupPatterns returns the patterns of a group, or a pattern as a list. */
export function groupPatterns(pattern: Pattern): Pattern[] {
  return pattern.type === "group" ? pattern.patterns : [pattern];
}
