import type { RdfTerm } from "@/parser/rdf-terms.ts";
import type { Expression, SelectQuery } from "@/parser/sparql-parser.ts";
import type {
  ExpressionEvaluationContext,
  ExpressionEvaluator,
} from "@/evaluator/expression-evaluator.ts";
import type { SelectSolution } from "@/evaluator/select-solution.ts";
import { aggregateResolver } from "@/evaluator/select-resolver.ts";
import { compareRdfTerms } from "@/term/mod.ts";

/** SortRow is a solution with its sort values, as far as they are known. */
interface SortRow {
  solution: SelectSolution;
  values: (RdfTerm | undefined)[];
  work: number;
}

/**
 * orderBindings sorts term bindings by the query's ORDER BY clauses, using
 * the term module's ordering (unbound lowest, then blank nodes, IRIs, and
 * literals; literals by datatype, numeric value, then lexical form, with
 * rdf:dirLangString values tie-broken by base direction). Comparison is
 * stable, so ties keep the evaluation order. Each solution's sort values are
 * evaluated once, when a comparison first needs them. Any expression the expression
 * evaluator supports (variables, constants, builtin function calls) can be
 * sorted on; genuinely unsupported expressions raise a clear error.
 *
 * A bare reference to a SELECT `(expression AS ?v)` alias (issue #201) sorts
 * by the alias's value: the alias is bound by the projection-conversion
 * Extend (§18.2.4.4) before ORDER BY runs (§18.2.5.1), so the comparator
 * evaluates the alias's expression over the solution — with aggregate
 * resolution for grouped solutions — instead of reading the (absent)
 * projected binding.
 */
export function orderBindings(
  solutions: SelectSolution[],
  order: NonNullable<SelectQuery["order"]>,
  expressionEvaluator: ExpressionEvaluator,
  context?: ExpressionEvaluationContext,
  projectionAliasMap: Map<string, Expression> = new Map(),
): SelectSolution[] {
  const sortValue = (
    solution: SelectSolution,
    expression: Expression,
  ): RdfTerm | undefined => {
    const resolver =
      solution.group === null
        ? undefined
        : aggregateResolver(solution, expressionEvaluator, context);
    return resolver === undefined
      ? expressionEvaluator.evaluate(expression, solution.binding, context)
      : expressionEvaluator.evaluateWithAggregates(
          expression,
          solution.binding,
          resolver,
          context,
        );
  };
  const resolve = (
    solution: SelectSolution,
    expression: Expression,
  ): RdfTerm | undefined => {
    const alias =
      "termType" in expression && expression.termType === "Variable"
        ? projectionAliasMap.get(expression.value)
        : undefined;
    return sortValue(solution, alias ?? expression);
  };
  const limits = context?.limits;
  limits?.countBytes(solutions.length * (80 + 24 * order.length));
  const rows: SortRow[] = solutions.map((solution) => ({
    solution,
    values: [],
    work: 1,
  }));
  const compare = (a: SortRow, b: SortRow): number => {
    for (let index = 0; index < order.length; index++) {
      for (const row of [a, b]) {
        if (row.values.length === index) {
          const value = resolve(row.solution, order[index].expression);
          row.values.push(value);
          row.work += limits?.readingWork(value) ?? 0;
        }
      }
      limits?.countWork(a.work + b.work);
      const result = compareRdfTerms(a.values[index], b.values[index]);
      if (result !== 0) {
        return order[index].descending === true ? -result : result;
      }
    }
    return 0;
  };
  return rows.sort(compare).map((row) => row.solution);
}
