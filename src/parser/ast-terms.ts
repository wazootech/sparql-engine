import type { RdfBaseQuad, RdfNamedNode, RdfTerm } from "@/parser/rdf-terms.ts";

/** Term uses the parser's RDF term representation. */
export type Term = RdfTerm;

/** VariableTerm names a variable without its sigil. */
export interface VariableTerm {
  termType: "Variable";
  value: string;
}

/** Wildcard selects every binding in scope. */
export interface Wildcard {
  termType: "Wildcard";
  value: "*";
}

/**
 * ReifiedQuad is an RDF/JS Quad produced by the parser from SPARQL
 * quoted-triple syntax. Two optional markers distinguish the RDF 1.2 forms:
 *
 * - `tripleTerm` marks data triple terms (`<<( s p o )>>`) — the evaluator
 *   treats them as data and never expands them into reifier statements.
 * - `reifier` carries the reifier binding of `<< s p o ~ r >>` so the
 *   evaluator binds it instead of minting a fresh internal reifier.
 */
export interface ReifiedQuad extends RdfBaseQuad {
  tripleTerm?: boolean;
  reifier?: Term;
}

/** PathElement is a predicate IRI or a nested property path. */
export type PathElement = RdfNamedNode | PropertyPath;

/** PropertyPath combines path elements with a path operator. */
export interface PropertyPath {
  type: "path";
  pathType: "|" | "/" | "^" | "+" | "*" | "?" | "!";
  items: PathElement[];
}

/** TriplePredicate allows a property path in predicate position. */
export type TriplePredicate = Term | PropertyPath;

/** Triple describes a triple pattern or template. */
export interface Triple {
  subject: Term;
  predicate: TriplePredicate;
  object: Term;
}
