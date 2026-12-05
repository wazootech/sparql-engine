import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { TermBinding } from "@/evaluator/join.ts";
import type { RdfBlankNode } from "@/parser/rdf-terms.ts";
import type { Pattern } from "@/parser/sparql-parser.ts";

/**
 * ExpressionEvaluationContext carries the pattern-evaluation hooks EXISTS and
 * NOT EXISTS need, injected by the group evaluator at every expression call
 * site (FILTER, BIND, ORDER BY, HAVING, projection). The expression layer
 * stays pure: it never references a store or pattern evaluator — it only
 * calls back through these hooks, so EXISTS works in every expression
 * position (nested &&, inside OPTIONAL, EXISTS-inside-EXISTS) uniformly.
 */
export interface ExpressionEvaluationContext {
  /**
   * evaluateExists returns whether the given graph pattern has at least one
   * solution when evaluated with the incoming solution as its only input
   * (correlated, bound to the current graph scope).
   */
  evaluateExists?: (pattern: Pattern, solution: TermBinding) => boolean;

  /**
   * evaluateNotExists is the negation of evaluateExists; defaults to
   * negating it when absent.
   */
  evaluateNotExists?: (pattern: Pattern, solution: TermBinding) => boolean;

  /**
   * baseIri is the resolved query base (from the BASE directive), used to
   * resolve relative IRI strings in IRI()/URI().
   */
  baseIri?: string;

  /**
   * bnodeMap is the per-solution blank-node cache for BNODE(str): the same
   * string maps to the same blank node within a single solution mapping,
   * while a fresh map per solution keeps nodes distinct across solutions
   * (SPARQL 1.1 §17.4.2.9). When it is absent, BNODE(str) uses the map the
   * request keeps for the solution (`limits.blankNodes`), which BIND hands on
   * to the solution it extends.
   */
  bnodeMap?: Map<string, RdfBlankNode>;

  /** limits counts the rows and work of the request being evaluated. */
  limits?: ExecutionLimits;
}
