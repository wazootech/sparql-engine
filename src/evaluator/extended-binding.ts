import type { TermBinding } from "@/evaluator/join-bindings.ts";
import type { RdfQuad, RdfTerm } from "@/parser/rdf-terms.ts";
import type { Term as SparqlTerm } from "@/parser/sparql-parser.ts";
import { getQueryVarName, isQueryVar } from "@/evaluator/scan-entry.ts";
import { sameRdfTerm } from "@/term/mod.ts";

/** PatternVariables names the variable at each position, "" for a constant. */
export interface PatternVariables {
  subject: string;
  predicate: string;
  object: string;
}

/** patternVariables returns the variables of a triple pattern. */
export function patternVariables(
  subject: SparqlTerm,
  predicate: SparqlTerm,
  object: SparqlTerm,
): PatternVariables {
  const nameOf = (term: SparqlTerm): string =>
    isQueryVar(term) ? getQueryVarName(term) : "";
  return {
    subject: nameOf(subject),
    predicate: nameOf(predicate),
    object: nameOf(object),
  };
}

/**
 * extendedBinding returns a copy of a binding with the terms of a quad, or null
 * when they do not agree. It copies only a binding that does, as most of a
 * pattern's candidates can fail and a binding can be wide.
 */
export function extendedBinding(
  binding: TermBinding,
  variables: PatternVariables,
  quad: RdfQuad,
): TermBinding | null {
  const { subject, predicate, object } = variables;
  if (
    !agrees(binding, subject, quad.subject) ||
    !agrees(binding, predicate, quad.predicate) ||
    !agrees(binding, object, quad.object) ||
    // A variable can also be at two positions of one pattern.
    (subject !== "" &&
      subject === predicate &&
      !sameRdfTerm(quad.subject, quad.predicate)) ||
    (subject !== "" &&
      subject === object &&
      !sameRdfTerm(quad.subject, quad.object)) ||
    (predicate !== "" &&
      predicate === object &&
      !sameRdfTerm(quad.predicate, quad.object))
  ) {
    return null;
  }
  const extended: TermBinding = { ...binding };
  if (subject !== "") {
    extended[subject] = quad.subject;
  }
  if (predicate !== "") {
    extended[predicate] = quad.predicate;
  }
  if (object !== "") {
    extended[object] = quad.object;
  }
  return extended;
}

/** agrees tells whether a binding has no other term for a variable. */
function agrees(binding: TermBinding, name: string, term: RdfTerm): boolean {
  if (name === "") {
    return true;
  }
  const bound: RdfTerm | undefined = binding[name];
  return bound === undefined || sameRdfTerm(bound, term);
}
