import type { Pattern, SelectQuery } from "@/parser/sparql-parser.ts";
import type { ExpressionEvaluationContext } from "@/evaluator/expression-evaluator.ts";
import type { ExistsScope } from "@/evaluator/exists-scope.ts";
import { innerJoin } from "@/evaluator/join.ts";
import { applySelectPipeline } from "@/evaluator/select-pipeline.ts";
import type { TermBinding } from "@/evaluator/join.ts";
import type { BgpState } from "@/evaluator/evaluate-group.ts";
import {
  evaluateExistsScoped,
  evaluateExistsGroup,
} from "@/evaluator/evaluate-exists-group.ts";

/** existsQuery evaluates an independent subquery inside EXISTS. */
export function existsQuery(
  state: BgpState,
  pattern: Extract<Pattern, { type: "query" }>,
  bindings: TermBinding[],
  scope: ExistsScope,
): TermBinding[] {
  const { baseIri, limits } = scope;
  // A subquery inside EXISTS evaluates independently of the enclosing
  // solutions (SPARQL 1.1 §18.2.4: subqueries are evaluated first,
  // then joined), mirroring the main path's fresh SparqlEvaluator.
  // Its WHERE runs over the graph-scoped candidate snapshot with the
  // same synchronous exists machinery, and the select pipeline
  // (VALUES, grouping, aggregates, HAVING, ORDER BY, projection,
  // DISTINCT/REDUCED, OFFSET, LIMIT) runs exactly as it does for the
  // main path via the shared applySelectPipeline.
  const selectQuery = pattern as unknown as SelectQuery;
  const subContext: ExpressionEvaluationContext = {
    evaluateExists: (subPattern, solution) =>
      evaluateExistsScoped(state, subPattern, solution, scope),
    baseIri: baseIri ?? selectQuery.base,
    limits,
  };
  const subRaw = evaluateExistsGroup(
    state,
    selectQuery.where ?? [],
    [{}],
    scope,
  );
  // The synchronous EXISTS index is guaranteed prepared here — this
  // code only runs from evaluateExists, which guards on it — so
  // EXISTS in the subquery's projection/ORDER BY/HAVING resolves.
  const subResults = applySelectPipeline(
    subRaw,
    selectQuery,
    state.expressionEvaluator,
    subContext,
  );
  return innerJoin(bindings, subResults, limits) as unknown as TermBinding[];
}
