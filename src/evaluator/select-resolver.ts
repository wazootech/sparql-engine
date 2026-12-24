import type { RdfTerm } from "@/parser/rdf-terms.ts";
import type { AggregateExpression } from "@/parser/sparql-parser.ts";
import type {
  ExpressionEvaluationContext,
  ExpressionEvaluator,
} from "@/evaluator/expression-evaluator.ts";
import type { SelectSolution } from "@/evaluator/select-solution.ts";
import { aggregateValue } from "@/evaluator/aggregate.ts";

/**
 * aggregateResolver returns the aggregate resolver for a grouped solution:
 * each aggregate expression evaluates over the group's raw solutions, and only
 * once for all the solutions that share `aggregates`.
 */
export function aggregateResolver(
  solution: SelectSolution,
  expressionEvaluator: ExpressionEvaluator,
  context?: ExpressionEvaluationContext,
): (aggregate: AggregateExpression) => RdfTerm | undefined {
  const group = solution.group;
  if (group === null) {
    return () => undefined;
  }
  const known = solution.aggregates;
  return (aggregate) => {
    if (known?.has(aggregate)) {
      return known.get(aggregate);
    }
    const value = aggregateValue(
      aggregate,
      group,
      (expression, binding) =>
        expressionEvaluator.evaluate(expression, binding, context),
      context?.limits,
    );
    known?.set(aggregate, value);
    return value;
  };
}
