import type { TermBinding } from "@/evaluator/join-bindings.ts";
import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import { readBoundTerm } from "@/evaluator/join-bindings.ts";
import type { SelectQuery } from "@/parser/sparql-parser.ts";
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
  const names: string[] = [];
  let wildcard = false;
  for (const variable of query.variables) {
    if (variable.termType === "Variable") {
      names.push(variable.value);
    } else if (variable.termType === "Wildcard") {
      wildcard = true;
    } else if (variable.termType === "VariableExpression") {
      names.push(variable.variable.value);
    }
  }
  const bindings = solutions.map((solution) => {
    limits?.countOutput(solution);
    return termBindingToWire(solution);
  });
  const vars = wildcard ? boundNames(solutions) : names;
  return { head: { vars }, results: { bindings } };
}

/** boundNames lists every variable that a solution binds, in order. */
function boundNames(solutions: TermBinding[]): string[] {
  const names = new Set<string>();
  for (const solution of solutions) {
    for (const name of Object.keys(solution)) {
      names.add(name);
    }
  }
  return [...names];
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
