import type {
  ReifiedQuad,
  Term as SparqlTerm,
  Triple,
} from "@/parser/sparql-parser.ts";
import { expandReifiedTriples, reifiedObject } from "@/evaluator/reified.ts";

/**
 * hasUnnamedReifier reports whether a term holds a reified triple whose
 * reifier is not named, or is a blank node.
 */
function hasUnnamedReifier(term: SparqlTerm): boolean {
  if (term.termType !== "Quad") {
    return false;
  }
  const quad = term as ReifiedQuad;
  if (quad.tripleTerm) {
    return false;
  }
  return (
    quad.reifier === undefined ||
    quad.reifier.termType === "BlankNode" ||
    hasUnnamedReifier(quad.subject) ||
    hasUnnamedReifier(quad.object)
  );
}

/**
 * expandDeleteTriples expands the reified triples of a DELETE template. A blank
 * node there matches any term, so a triple with an unnamed reifier would delete
 * more than what is written; it stays as it is.
 */
export function expandDeleteTriples(triples: Triple[]): Triple[] {
  const kept: Triple[] = [];
  const named: Triple[] = [];
  for (const triple of triples) {
    const quad = reifiedObject(triple);
    const inObject =
      quad === null
        ? hasUnnamedReifier(triple.object)
        : hasUnnamedReifier(quad.subject) || hasUnnamedReifier(quad.object);
    if (inObject || hasUnnamedReifier(triple.subject)) {
      kept.push(triple);
    } else {
      named.push(triple);
    }
  }
  return kept.concat(expandReifiedTriples(named));
}
