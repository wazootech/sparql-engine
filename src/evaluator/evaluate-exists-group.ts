import type { Pattern } from "@/parser/sparql-parser.ts";
import type { ExistsScope } from "@/evaluator/exists-scope.ts";
import { innerJoin } from "@/evaluator/join.ts";
import type { TermBinding } from "@/evaluator/join.ts";
import type { BgpState } from "@/evaluator/evaluate-group.ts";
import { evaluateExistsPattern } from "@/evaluator/evaluate-exists-pattern.ts";
import { nestedScope } from "@/evaluator/exists-outer.ts";
import { isJoin, joinsFrom, seedRows } from "@/evaluator/exists-seeds.ts";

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
  const probe: ExistsScope = { ...scope, solution, nested: false };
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
 */
export function evaluateExistsGroup(
  state: BgpState,
  patterns: Pattern[],
  bindings: TermBinding[],
  scope: ExistsScope,
): TermBinding[] {
  // The synchronous EXISTS path stays eager (the decided sync-hook
  // contract): every pattern form returns a materialized array, including
  // the join generators collected at each pattern's return.
  let result = bindings;
  for (const pattern of patterns) {
    if (pattern.type !== "filter") {
      result = evaluateExistsPattern(state, pattern, result, scope);
    }
  }
  // A FILTER applies to its whole group, wherever it is written (SPARQL 1.1
  // §5.2.2), so filters run last.
  for (const pattern of patterns) {
    if (pattern.type === "filter") {
      result = evaluateExistsPattern(state, pattern, result, scope);
    }
  }
  return result;
}

/**
 * evaluateNestedGroup evaluates a nested group on its own: it sees the outer
 * solution, but not what the solutions before it bind. It may leave out rows
 * that are compatible with none of those solutions.
 */
export function evaluateNestedGroup(
  state: BgpState,
  patterns: Pattern[],
  bindings: TermBinding[],
  scope: ExistsScope,
): TermBinding[] {
  const inside = nestedScope(scope);
  const others = patterns.filter((pattern) => pattern.type !== "filter");
  const filters = patterns.filter((pattern) => pattern.type === "filter");
  let rows: TermBinding[] = [{}];
  others.forEach((pattern, index) => {
    if (isJoin(pattern) && (index === 0 || !isJoin(others[index - 1]))) {
      const seeds = seedRows(joinsFrom(others, index), bindings, scope.limits);
      // Adding them must not cost more than reading the graph does.
      const cost = rows.length * (seeds?.length ?? 0);
      const free = Math.max(rows.length, seeds?.length ?? 0);
      if (seeds !== null && cost <= Math.max(free, scope.candidates.length)) {
        rows = innerJoin(rows, seeds, scope.limits) as unknown as TermBinding[];
      }
    }
    rows = evaluateExistsPattern(state, pattern, rows, inside);
  });
  return evaluateExistsGroup(state, filters, rows, inside);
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
