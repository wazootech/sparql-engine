import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { TermBinding } from "@/evaluator/join-bindings.ts";
import type { RdfTerm } from "@/parser/rdf-terms.ts";

/**
 * extendSolution binds a variable to the value of a BIND expression, as
 * Extend(P, var, expr) does (SPARQL 1.1 §18.2.2.2). An evaluation error, or a
 * variable already bound from an outer scope, leaves the solution unchanged.
 * The extended solution keeps the BNODE(str) map of the one it came from.
 */
export function extendSolution(
  binding: TermBinding,
  variable: string,
  value: RdfTerm | undefined,
  limits: ExecutionLimits | undefined,
): TermBinding {
  if (value === undefined || binding[variable] !== undefined) {
    limits?.countWork(1);
    return binding;
  }
  const extended = { ...binding, [variable]: value };
  limits?.blankNodes.keep(binding, extended);
  limits?.countRow(extended);
  return extended;
}
