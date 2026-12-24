import type { Pattern } from "@/parser/sparql-parser.ts";
import type { ExistsScope } from "@/evaluator/exists-scope.ts";
import { innerJoin } from "@/evaluator/join.ts";
import type { TermBinding } from "@/evaluator/join.ts";
import type { BgpState } from "@/evaluator/evaluate-group.ts";
import { evaluateExistsPattern } from "@/evaluator/evaluate-exists-pattern.ts";
import { nestedScope, termsOf } from "@/evaluator/exists-outer.ts";
import { addAllInScope } from "@/parser/sparql-scope.ts";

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
 * solution, but not what its siblings bind.
 */
export function evaluateNestedGroup(
  state: BgpState,
  patterns: Pattern[],
  scope: ExistsScope,
): TermBinding[] {
  return evaluateExistsGroup(state, patterns, [{}], nestedScope(scope));
}

/** joinNestedGroup joins solutions with those of a nested group. */
export function joinNestedGroup(
  state: BgpState,
  patterns: Pattern[],
  bindings: TermBinding[],
  scope: ExistsScope,
): TermBinding[] {
  // A group of only joins gives the same rows from the incoming solutions,
  // which find their matches in the index instead of reading all of them.
  if (patterns.every(isJoin)) {
    return evaluateExistsGroup(state, patterns, bindings, scope);
  }
  if (patterns.every(isBgpOrFilter)) {
    return joinFilteredBgp(state, patterns, bindings, scope);
  }
  return innerJoin(
    bindings,
    evaluateNestedGroup(state, patterns, scope),
    scope.limits,
  ) as unknown as TermBinding[];
}

/**
 * joinFilteredBgp joins solutions with a group of only BGPs and filters. The
 * BGPs join from the incoming solutions, so they still use the index, and the
 * filters see only the variables that the group itself binds.
 */
function joinFilteredBgp(
  state: BgpState,
  patterns: Pattern[],
  bindings: TermBinding[],
  scope: ExistsScope,
): TermBinding[] {
  const filters = patterns.filter((pattern) => pattern.type === "filter");
  const joins = patterns.filter((pattern) => pattern.type !== "filter");
  const names = new Set<string>();
  addAllInScope(joins, names);
  const inside = nestedScope(scope);
  return evaluateExistsGroup(state, joins, bindings, scope).filter((row) => {
    const own = termsOf(row, names);
    scope.limits?.countCopy(own);
    return evaluateExistsGroup(state, filters, [own], inside).length > 0;
  });
}

/** groupPatterns returns the patterns of a group, or a pattern as a list. */
export function groupPatterns(pattern: Pattern): Pattern[] {
  return pattern.type === "group" ? pattern.patterns : [pattern];
}

/** isJoin reports whether a pattern only joins its rows with those before it. */
function isJoin(pattern: Pattern): boolean {
  return (
    pattern.type !== "filter" &&
    pattern.type !== "bind" &&
    pattern.type !== "optional" &&
    pattern.type !== "minus"
  );
}

/** isBgpOrFilter reports whether a pattern is a BGP or a filter. */
function isBgpOrFilter(pattern: Pattern): boolean {
  return pattern.type === "bgp" || pattern.type === "filter";
}
