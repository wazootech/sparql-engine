import { CountedKeys } from "@/evaluator/counted-keys.ts";
import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import { groupingKeyVariableName } from "@/evaluator/grouping-key.ts";
import { expressionUsesUnboundVariable } from "@/evaluator/expression-utils.ts";
import type { RdfTerm } from "@/parser/rdf-terms.ts";
import type {
  AggregateExpression,
  Expression,
  Grouping,
} from "@/parser/sparql-parser.ts";
import { termKey } from "@/term/mod.ts";
import type { TermBinding } from "@/evaluator/join.ts";
import {
  groupConcat,
  isAggregateWildcard,
  isNew,
  minMaxAggregate,
  WILDCARD_MARKER,
} from "@/evaluator/aggregate-helpers.ts";
import {
  avgAggregate,
  integerLiteral,
  sumAggregate,
} from "@/evaluator/aggregate-numeric.ts";

/**
 * SolutionGroup is one GROUP BY partition: the group's key binding (the
 * group expressions' values) and the raw solutions it was formed from,
 * which the aggregates evaluate over.
 */
export type SolutionGroup = {
  key: TermBinding;
  solutions: TermBinding[];
};

/**
 * groupSolutions partitions solutions by the GROUP BY expressions: two
 * solutions share a group exactly when every group expression evaluates to
 * the same value (undefined values group together). The key binding carries
 * each group expression's value under its variable when the expression is a
 * variable or carries an AS ?v alias; bare expressions only partition.
 * `keeps` leaves out the groups whose key it rejects, before they are built.
 *
 * Prior art: partitioning by a hashed group key (each solution hashes its
 * group-expression values and appends to the matching bucket) is
 * hash-based grouping/aggregation, the classic main-memory aggregation
 * strategy.
 * @see {@link https://doi.org/10.1145/152610.152611 Graefe, "Query Evaluation Techniques for Large Databases," ACM Computing Surveys 25(2), 1993, pp. 73–170}
 */
export function groupSolutions(
  solutions: TermBinding[],
  grouping: Grouping[],
  evaluate: (
    expression: Expression,
    binding: TermBinding,
  ) => RdfTerm | undefined,
  limits?: ExecutionLimits,
  keeps?: (key: TermBinding) => boolean,
): SolutionGroup[] {
  const groups = new Map<string, SolutionGroup>();
  for (const solution of solutions) {
    const key: TermBinding = {};
    const values: (RdfTerm | undefined)[] = [];
    for (const entry of grouping) {
      const expr = entry.expression ?? (entry as unknown as Expression);
      const value = evaluate(expr, solution);
      const varName = groupingKeyVariableName(entry);
      if (varName !== undefined && value !== undefined) {
        key[varName] = value;
      }
      values.push(value);
    }
    let size = 0;
    for (const value of values) {
      size += limits?.termSize(value ?? null) ?? 0;
    }
    if (keeps !== undefined && !keeps(key)) {
      limits?.countWork(1 + size / 16);
      continue;
    }
    limits?.countBytes(16);
    limits?.countKey(size);
    const groupKey = values
      .map((value) => (value === undefined ? "\u0001" : termKey(value)))
      .join("\u0002");
    let group = groups.get(groupKey);
    if (group === undefined) {
      limits?.countCopy(key);
      group = { key, solutions: [] };
      groups.set(groupKey, group);
    } else {
      limits?.dropKey(size);
    }
    group.solutions.push(solution);
  }
  return [...groups.values()];
}

// See docs/05-testing.md for the Comunica version.
/**
 * aggregateValue computes one aggregate over a group's raw solutions. The
 * contract is Comunica's observable behavior, pinned differentially: COUNT
 * returns the count of defined argument values (all solutions for COUNT(*));
 * SUM/AVG promote numerically (integer stays exact via BigInt, decimal and
 * double follow XPath promotion) and are unbound when any bound argument is
 * non-numeric; empty SUM/AVG/COUNT are the integer 0; MIN/MAX use term
 * ordering; SAMPLE is the first defined value; GROUP_CONCAT joins the string
 * forms of defined values with the separator (default a single space) and is
 * "" when nothing is defined. DISTINCT pre-deduplicates argument values (or
 * whole solutions for DISTINCT *).
 *
 * A solution that leaves a variable of the argument unbound is skipped, but
 * any other failure makes SUM, AVG, MIN, MAX and GROUP_CONCAT unbound, as in
 * Comunica. COUNT and SAMPLE ignore the failure (SPARQL 1.1 §18.5.1).
 */
export function aggregateValue(
  aggregate: AggregateExpression,
  solutions: TermBinding[],
  evaluate: (
    expression: Expression,
    binding: TermBinding,
  ) => RdfTerm | undefined,
  limits?: ExecutionLimits,
): RdfTerm | undefined {
  const wildcard = isAggregateWildcard(aggregate);
  if (wildcard && aggregate.aggregation !== "count") {
    throw new Error(`Unsupported aggregate over *: ${aggregate.aggregation}`);
  }
  const values: (RdfTerm | undefined)[] = [];
  let failed = false;
  const seen = new CountedKeys(limits);
  for (const solution of solutions) {
    limits?.countWork(1);
    let value: RdfTerm | undefined;
    if (wildcard) {
      value = WILDCARD_MARKER;
    } else {
      // The wildcard check is a runtime test (sparqljs emits {} for it);
      // TS still sees the union, so narrow with a cast.
      const expression = aggregate.expression as Expression;
      value = evaluate(expression, solution);
      failed =
        failed ||
        (value === undefined &&
          !expressionUsesUnboundVariable(expression, solution));
    }
    if (aggregate.distinct && !isNew(seen, solution, value, wildcard, limits)) {
      continue;
    }
    values.push(value);
  }
  const defined = values.filter((v) => v !== undefined) as RdfTerm[];

  const strict = !["count", "sample"].includes(aggregate.aggregation);
  if (failed && strict) {
    return undefined;
  }

  switch (aggregate.aggregation) {
    case "count":
      return integerLiteral(defined.length);
    case "sum":
      limits?.countSum(defined);
      return sumAggregate(defined);
    case "avg":
      limits?.countSum(defined);
      return avgAggregate(defined);
    case "min":
    case "max":
      return minMaxAggregate(aggregate.aggregation, defined, limits);
    case "sample":
      return defined.length === 0 ? undefined : defined[0];
    case "group_concat":
      return groupConcat(aggregate.separator, defined, limits);
    default:
      throw new Error(`Unsupported aggregate: ${aggregate.aggregation}`);
  }
}
