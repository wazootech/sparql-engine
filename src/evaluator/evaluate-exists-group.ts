import type { Pattern } from "@/parser/sparql-parser.ts";
import type { ExistsScope } from "@/evaluator/exists-scope.ts";
import type { TermBinding } from "@/evaluator/join.ts";
import type { BgpState } from "@/evaluator/evaluate-group.ts";
import { evaluateExistsPattern } from "@/evaluator/evaluate-exists-pattern.ts";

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
  const patterns = pattern.type === "group" ? pattern.patterns : [pattern];
  return evaluateExistsGroup(state, patterns, [solution], scope).length > 0;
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
    result = evaluateExistsPattern(state, pattern, result, scope);
  }
  return result;
}
