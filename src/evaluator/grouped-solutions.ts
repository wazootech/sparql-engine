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
 * Groups that can't join with any row are left out early, which changes no
 * result: HAVING only filters groups, and never looks at another one.
 */
export function groupedSolutions(
  bindings: TermBinding[],
  query: SelectQuery,
  expressionEvaluator: ExpressionEvaluator,
  context: ExpressionEvaluationContext,
): SelectSolution[] {
  const { limits } = context;
  const grouping = query.group ?? [];
  // An empty VALUES block has no rows, so nothing joins with it.
  if (query.values?.length === 0) {
    return [];
  }
  const rows = query.values && valuesBindings(query.values, limits);
  const groups =
    grouping.length > 0
      ? groupSolutions(
          bindings,
          grouping,
          (expression, binding) =>
            expressionEvaluator.evaluate(expression, binding, context),
          limits,
          rows && keyFilter(rows),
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
  return rows === undefined
    ? passing
    : joinGroupsWithValues(passing, rows, limits);
}

/**
 * keyFilter returns a quick test that rejects only group keys that no VALUES
 * row can join: a variable that every row binds has a value that none of them
 * has. A row with UNDEF joins any value, and so does a key without the variable,
 * so neither rejects. Keys that pass can still fail the join. It compares the
 * text of the terms, which equal terms share; triple terms have none.
 */
function keyFilter(rows: TermBinding[]): (key: TermBinding) => boolean {
  const accepted = new Map<string, Set<string>>();
  for (const name of Object.keys(rows[0])) {
    const terms = rows.map((row) => row[name]);
    if (terms.every((term) => term !== undefined && term.termType !== "Quad")) {
      accepted.set(name, new Set(terms.map((term) => term.value)));
    }
  }
  return (key) => {
    for (const [name, values] of accepted) {
      const term = key[name];
      if (term !== undefined && !values.has(term.value)) {
        return false;
      }
    }
    return true;
  };
}

/** joinGroupsWithValues joins each group's key with the rows of a VALUES block. */
function joinGroupsWithValues(
  solutions: SelectSolution[],
  rows: TermBinding[],
  limits?: ExecutionLimits,
): SelectSolution[] {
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
