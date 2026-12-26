import type {
  ExpressionEvaluationContext,
  ExpressionEvaluator,
} from "@/evaluator/expression-evaluator.ts";
import type { SelectQuery } from "@/parser/sparql-parser.ts";
import type { SelectSolution } from "@/evaluator/select-solution.ts";
import type { TermBinding } from "@/evaluator/join.ts";
import { CountedKeys } from "@/evaluator/counted-keys.ts";
import { SOLUTION_BYTES } from "@/evaluator/term-size.ts";
import { copyBoundTerm } from "@/evaluator/join-bindings.ts";
import { expressionContainsAggregate } from "@/evaluator/expression-utils.ts";
import { groupedSolutions } from "@/evaluator/grouped-solutions.ts";
import { joinValues } from "@/evaluator/join-values.ts";
import { orderBindings } from "@/evaluator/select-order.ts";
import {
  projectionAliases,
  projectSolutionToTermBinding,
} from "@/evaluator/select-project.ts";
import { termKey } from "@/term/mod.ts";
export { pipelineNeedsExistsIndex } from "@/evaluator/select-having.ts";
export type { SelectSolution } from "@/evaluator/select-solution.ts";
/**
 * applySelectPipeline turns a query's raw BGP solutions into its final
 * projected term bindings: GROUP BY / aggregates, HAVING, VALUES join,
 * ORDER BY, projection, DISTINCT/REDUCED dedup, OFFSET, and LIMIT. It is
 * fully synchronous — the WHERE evaluation is the caller's job — so it is
 * shared by the async SparqlEvaluator (which evaluates the WHERE over the
 * store) and the synchronous EXISTS subquery path (which evaluates it over
 * the graph-scoped candidate snapshot). One pipeline, both call sites.
 *
 * Prior art: the stage order — GROUP BY / aggregates, HAVING, VALUES as a
 * natural join, ORDER BY, projection, then DISTINCT/REDUCED and
 * OFFSET/LIMIT — follows the SPARQL 1.1 evaluation order (§18.2.4–§18.5)
 * over the formal algebra of Pérez, Arenas & Gutierrez.
 * @see {@link https://www.w3.org/TR/sparql11-query/ Harris & Seaborne (eds.), "SPARQL 1.1 Query Language," W3C Recommendation, 2013}
 * @see {@link https://doi.org/10.1145/1567274.1567278 Pérez, Arenas & Gutierrez, "Semantics and Complexity of SPARQL," ACM TODS 34(3), 2009, art. 16}
 */
export function applySelectPipeline(
  rawBindings: TermBinding[],
  query: SelectQuery,
  expressionEvaluator: ExpressionEvaluator,
  context: ExpressionEvaluationContext,
): TermBinding[] {
  const { limits } = context;
  const vars: string[] = [];
  const projections = projectionAliases(query);
  let wildcard = false;
  for (const v of query.variables) {
    if (v.termType === "Variable") {
      vars.push(v.value);
    } else if (v.termType === "Wildcard") {
      wildcard = true;
    } else if (v.termType === "VariableExpression") {
      vars.push(v.variable.value);
      projections.set(v.variable.value, v.expression);
    }
  }

  const hasGrouping = (query.group ?? []).length > 0;
  const hasAggregates =
    [...projections.values()].some(expressionContainsAggregate) ||
    (query.order ?? []).some((clause) =>
      expressionContainsAggregate(clause.expression),
    ) ||
    (query.having ?? []).some(expressionContainsAggregate);

  let solutions: SelectSolution[];
  if (hasGrouping || hasAggregates) {
    limits?.countBytes(SOLUTION_BYTES * rawBindings.length);
    solutions = groupedSolutions(
      rawBindings,
      query,
      expressionEvaluator,
      context,
    );
  } else {
    // An empty VALUES block has no rows, so nothing joins with it.
    const bindings =
      query.values === undefined
        ? rawBindings
        : joinValues(rawBindings, query.values, limits);
    limits?.countBytes(SOLUTION_BYTES * bindings.length);
    solutions = bindings.map((binding) => ({ binding, group: null }));
  }

  const ordered = query.order?.length
    ? orderBindings(
        solutions,
        query.order,
        expressionEvaluator,
        context,
        projections,
      )
    : solutions;

  const projected: TermBinding[] = ordered.map((solution) => {
    // DISTINCT compares rows, so what blank nodes matched goes before it.
    const row = withoutBlankNodes(
      projectSolutionToTermBinding(
        solution,
        wildcard,
        vars,
        projections,
        expressionEvaluator,
        context,
      ),
    );
    limits?.countWork(1);
    limits?.countCopy(row);
    return row;
  });

  let filteredBindings = projected;
  // See docs/05-testing.md for the Comunica version.
  // REDUCED is a permitted hint to drop duplicates; per the REDUCED decision
  // it is implemented as full dedup (REDUCED ≡ DISTINCT), which is strictly
  // stronger than the spec floor and matches Comunica/Oxigraph on ≤100-
  // distinct inputs.
  if (query.distinct || query.reduced) {
    const seen = new CountedKeys(limits);
    filteredBindings = filteredBindings.filter((b) =>
      seen.add(limits?.rowSize(b) ?? 0, () =>
        Object.keys(b)
          .sort()
          .map((k) => `${k}:${termKey(b[k])}`)
          .join("\u0000"),
      ),
    );
  }
  if (query.offset !== undefined) {
    filteredBindings = filteredBindings.slice(query.offset);
  }
  if (query.limit !== undefined) {
    filteredBindings = filteredBindings.slice(0, query.limit);
  }
  return filteredBindings;
}

/** withoutBlankNodes drops what the query's own blank nodes matched. */
function withoutBlankNodes(binding: TermBinding): TermBinding {
  const names = Object.keys(binding);
  if (!names.some((name) => name.startsWith("_:"))) {
    return binding;
  }
  const clean: TermBinding = {};
  for (const name of names) {
    if (!name.startsWith("_:")) {
      copyBoundTerm(binding, clean, name);
    }
  }
  return clean;
}
