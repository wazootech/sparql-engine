import type { TermBinding } from "@/evaluator/join.ts";
import type { RdfTerm } from "@/parser/rdf-terms.ts";
import type { AggregateExpression } from "@/parser/sparql-parser.ts";

/**
 * SelectSolution is one SELECT output row: the binding to project plus,
 * when the query has GROUP BY, the group's raw solutions that aggregates
 * resolve over (null when ungrouped).
 */
export type SelectSolution = {
  binding: TermBinding;
  group: TermBinding[] | null;
  /**
   * aggregates holds the values already computed for the group, when a trailing
   * VALUES can turn the group into several solutions.
   */
  aggregates?: Map<AggregateExpression, RdfTerm | undefined>;
};
