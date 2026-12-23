import type { RdfTerm } from "@/parser/rdf-terms.ts";
import type { Term as SparqlTerm } from "@/parser/sparql-parser.ts";
import type { TermBinding } from "@/evaluator/bgp-evaluator.ts";
import { convertTerm } from "@/evaluator/pattern-quads.ts";

/**
 * ResolvedTemplateTerm is the result of resolving one template position
 * against a solution binding.
 */
export type ResolvedTemplateTerm =
  | { kind: "wildcard" } // DELETE template blank node: matches any term
  | { kind: "value"; term: RdfTerm }
  | { kind: "skip" }; // unbound template variable: triple not instantiated
/**
 * resolveDeleteTerm resolves one template position for deletion. Variables
 * come from the binding (unbound skips the triple); blank nodes match any
 * term; constants resolve to their term.
 */
export function resolveDeleteTerm(
  term: SparqlTerm,
  binding: TermBinding,
): ResolvedTemplateTerm {
  if (term.termType === "Variable") {
    const bound = binding[term.value];
    if (!bound) {
      return { kind: "skip" };
    }
    return {
      kind: "value",
      term: bound,
    };
  }
  if (term.termType === "BlankNode") {
    return { kind: "wildcard" };
  }
  return { kind: "value", term: convertTerm(term, null) };
}
