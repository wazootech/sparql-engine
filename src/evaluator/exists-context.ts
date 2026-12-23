import type { RdfQuad, RdfSource } from "@/parser/rdf-terms.ts";
import type { Expression, Pattern } from "@/parser/sparql-parser.ts";
import type { ExpressionEvaluationContext } from "@/evaluator/expression-evaluator.ts";
import { resolveGraphScope } from "@/quad-store.ts";
import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import { existsScope, type ExistsSnapshot } from "@/evaluator/exists-scope.ts";
import type { BindingFilter, TermBinding } from "@/evaluator/join.ts";
import type { BgpState } from "@/evaluator/evaluate-group.ts";
import { evaluateExistsScoped } from "@/evaluator/evaluate-exists-group.ts";

/**
 * optionalExpressionFilter composes OPTIONAL FILTER expressions into one
 * predicate so scriptc never has to compile an array of filter callbacks.
 */
export function optionalExpressionFilter(
  state: BgpState,
  filters: Expression[],
  context: ExpressionEvaluationContext,
): BindingFilter | undefined {
  if (filters.length === 0) {
    return undefined;
  }
  return (binding: TermBinding) => {
    for (const expression of filters) {
      if (
        !state.expressionEvaluator.filterPasses(expression, binding, context)
      ) {
        return false;
      }
    }
    return true;
  };
}

/**
 * existsContext builds the expression evaluation context bound to the
 * current graph scope of a group evaluation, for FILTER / BIND / OPTIONAL
 * conditions evaluated inside it.
 */
export function existsContext(
  state: BgpState,
  store: RdfSource<RdfQuad>,
  baseIri?: string,
  limits?: ExecutionLimits,
): ExpressionEvaluationContext {
  const graph = resolveGraphScope(store);
  return {
    evaluateExists: (pattern: Pattern, solution: TermBinding) =>
      state.evaluator.evaluateExists(pattern, solution, graph, baseIri, limits),
    baseIri,
    limits,
  };
}

/**
 * scopedExistsContext builds an expression context whose EXISTS hooks probe
 * an already graph-scoped candidate set, computed once per context instead
 * of re-filtering the snapshot for every solution. Callers gate on
 * expressionContainsExists first, so the EXISTS index is guaranteed
 * prepared — mirroring evaluateExistsScoped's reuse of the enclosing
 * call's candidates for the main-path FILTER / BIND / OPTIONAL conditions.
 */
export function scopedExistsContext(
  state: BgpState,
  store: RdfSource<RdfQuad>,
  snapshot: ExistsSnapshot | null,
  baseIri?: string,
  limits?: ExecutionLimits,
): ExpressionEvaluationContext {
  if (snapshot === null) {
    throw new Error(
      "EXISTS requires a prepared pattern index: call prepareExistsIndex() first",
    );
  }
  // The scoped candidates and index are captured once per context, so a
  // concurrent call's rebuild never swaps them mid-evaluation (issue #72).
  const scope = existsScope(
    snapshot,
    resolveGraphScope(store),
    baseIri,
    limits,
  );
  return {
    evaluateExists: (pattern: Pattern, solution: TermBinding) =>
      evaluateExistsScoped(state, pattern, solution, scope),
    baseIri,
    limits,
  };
}
