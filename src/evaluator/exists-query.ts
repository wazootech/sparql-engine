import type { Pattern, SelectQuery } from "@/parser/sparql-parser.ts";
import type { ExpressionEvaluationContext } from "@/evaluator/expression-evaluator.ts";
import type { ExistsScope } from "@/evaluator/exists-scope.ts";
import { innerJoin } from "@/evaluator/join.ts";
import { copyBoundTerm } from "@/evaluator/join-bindings.ts";
import { applySelectPipeline } from "@/evaluator/select-pipeline.ts";
import { projectionAliases } from "@/evaluator/select-project.ts";
import { addProjected } from "@/parser/sparql-scope.ts";
import type { TermBinding } from "@/evaluator/join.ts";
import type { BgpState } from "@/evaluator/evaluate-group.ts";
import {
  evaluateExistsScoped,
  evaluateExistsGroup,
} from "@/evaluator/evaluate-exists-group.ts";

/** existsQuery evaluates a subquery inside EXISTS. */
export function existsQuery(
  state: BgpState,
  pattern: Extract<Pattern, { type: "query" }>,
  bindings: TermBinding[],
  scope: ExistsScope,
): TermBinding[] {
  const { baseIri, limits } = scope;
  // Like any group inside EXISTS, a subquery starts from what it sees of the
  // outer solution, and is joined with its siblings afterwards. Its WHERE runs
  // over the graph-scoped candidate snapshot with the same synchronous exists
  // machinery, and the select pipeline (grouping, aggregates, HAVING, VALUES,
  // ORDER BY, projection, DISTINCT/REDUCED, OFFSET, LIMIT) runs exactly as it
  // does for the main path via the shared applySelectPipeline.
  const selectQuery = pattern as unknown as SelectQuery;
  const solution = subquerySolution(selectQuery, scope.solution);
  const inside: ExistsScope = { ...scope, solution };
  const subContext: ExpressionEvaluationContext = {
    evaluateExists: (subPattern, row) =>
      evaluateExistsScoped(state, subPattern, row, inside),
    baseIri: baseIri ?? selectQuery.base,
    limits,
  };
  const subRaw = evaluateExistsGroup(
    state,
    selectQuery.where ?? [],
    [solution],
    inside,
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

/**
 * subquerySolution returns what a subquery sees of the outer solution: the
 * variables it projects, as another variable only shares its name. That is our
 * choice, like Oxigraph's. The SPARQL 1.2 draft (§18.6.2) shows it all of them,
 * which https://github.com/w3c/sparql-query/issues/475 questions. An
 * `(expression AS ?v)` in SELECT or in a BIND sets ?v itself, and is compared
 * when the rows join.
 */
function subquerySolution(
  query: SelectQuery,
  solution: TermBinding,
): TermBinding {
  const names = new Set<string>();
  addProjected(query, names);
  for (const alias of projectionAliases(query).keys()) {
    names.delete(alias);
  }
  dropAssigned(query.where ?? [], names);
  const visible: TermBinding = {};
  for (const name of names) {
    if (solution[name] !== undefined) {
      copyBoundTerm(solution, visible, name);
    }
  }
  return visible;
}

/** dropAssigned removes the variables that a BIND sets, except in a subquery. */
function dropAssigned(patterns: Pattern[], names: Set<string>): void {
  for (const pattern of patterns) {
    if (pattern.type === "bind") {
      names.delete(pattern.variable.value);
    } else if (
      pattern.type === "group" ||
      pattern.type === "graph" ||
      pattern.type === "minus" ||
      pattern.type === "optional" ||
      pattern.type === "union"
    ) {
      dropAssigned(pattern.patterns, names);
    }
  }
}
