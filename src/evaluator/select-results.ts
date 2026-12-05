import type { TermBinding } from "@/evaluator/join-bindings.ts";
import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import { readBoundTerm } from "@/evaluator/join-bindings.ts";
import type { SelectQuery } from "@/parser/sparql-parser.ts";
import { addProjected } from "@/parser/sparql-scope.ts";
import type {
  SparqlBinding,
  SparqlSelectResults,
  SparqlValue,
} from "@/sparql-engine-interface.ts";
import { rdfTermToSparqlValue } from "@/term/mod.ts";

/**
 * selectResults converts the solutions of a SELECT query to its result. Each
 * row counts before it is converted.
 */
export function selectResults(
  query: SelectQuery,
  solutions: TermBinding[],
  limits?: ExecutionLimits,
): SparqlSelectResults {
  const names = new Set<string>();
  addProjected(query, names);
  const bindings = solutions.map((solution) => {
    limits?.countOutput(solution);
    return termBindingToWire(solution);
  });
  return { head: { vars: [...names] }, results: { bindings } };
}

/**
 * termBindingToWire converts a term-space binding to the SparqlValue wire
 * format. Every variable name is a declared string, so no key is coerced in
 * the native build (issue #247).
 */
function termBindingToWire(binding: TermBinding): SparqlBinding {
  const wire: SparqlBinding = {};
  for (const variableName of Object.keys(binding)) {
    const boundTerm = readBoundTerm(binding, variableName);
    if (boundTerm !== undefined) {
      writeWireValue(wire, variableName, rdfTermToSparqlValue(boundTerm));
    }
  }
  return wire;
}

function writeWireValue(
  wire: SparqlBinding,
  variableName: string,
  value: SparqlValue,
): void {
  wire[variableName] = value;
}
