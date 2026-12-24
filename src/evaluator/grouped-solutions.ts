import type {
  ExpressionEvaluationContext,
  ExpressionEvaluator,
} from "@/evaluator/expression-evaluator.ts";
import type { SelectQuery } from "@/parser/sparql-parser.ts";
import type { SelectSolution } from "@/evaluator/select-solution.ts";
import type { TermBinding } from "@/evaluator/join.ts";
import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import { groupSolutions } from "@/evaluator/aggregate.ts";
import { joinRows, valuesBindings } from "@/evaluator/join-values.ts";
import { havingPasses } from "@/evaluator/select-having.ts";
import { SOLUTION_BYTES } from "@/evaluator/term-size.ts";

/**
 * groupedSolutions turns the WHERE solutions of a grouped query into one
 * solution per group, keeps those that pass HAVING, and joins them with the
 * trailing VALUES. In that order (SPARQL 1.1 §18.2.4), aggregates and HAVING
 * never see the VALUES variables; the SELECT expressions and ORDER BY do.
 */
export function groupedSolutions(
  bindings: TermBinding[],
  query: SelectQuery,
  expressionEvaluator: ExpressionEvaluator,
  context: ExpressionEvaluationContext,
): SelectSolution[] {
  const { limits } = context;
  const grouping = query.group ?? [];
  const groups =
    grouping.length > 0
      ? groupSolutions(
          bindings,
          grouping,
          (expression, binding) =>
            expressionEvaluator.evaluate(expression, binding, context),
          limits,
        )
      : [{ key: {} as TermBinding, solutions: bindings }];
  const having = query.having ?? [];
  const passing = groups
    .map((group): SelectSolution => ({
      binding: group.key,
      group: group.solutions,
    }))
    .filter((solution) =>
      having.every((expression) =>
        havingPasses(expression, solution, expressionEvaluator, context),
      ),
    );
  return query.values === undefined
    ? passing
    : joinGroupsWithValues(passing, query.values, limits);
}

/** joinGroupsWithValues joins each group's key with the rows of a VALUES block. */
function joinGroupsWithValues(
  solutions: SelectSolution[],
  values: NonNullable<SelectQuery["values"]>,
  limits?: ExecutionLimits,
): SelectSolution[] {
  const rows = valuesBindings(values, limits);
  const joined: SelectSolution[] = [];
  for (const { binding, group } of solutions) {
    const merged: TermBinding[] = [];
    joinRows(binding, rows, merged, limits);
    limits?.countBytes(SOLUTION_BYTES * merged.length);
    const aggregates: SelectSolution["aggregates"] = new Map();
    for (const row of merged) {
      joined.push({ binding: row, group, aggregates });
    }
  }
  return joined;
}
