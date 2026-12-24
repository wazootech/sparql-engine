/**
 * triple-term-subjects.ts keeps updates from creating, or silently losing,
 * triples whose subject is a triple term. RDF 1.2 allows a triple term only as
 * an object, but a store may hold such triples from an earlier version.
 */

import type { TermBinding } from "@/evaluator/bgp-evaluator.ts";
import { expandReifiedTriples } from "@/evaluator/reified.ts";
import { templateGraph, templateTriples } from "@/evaluator/update-template.ts";
import type { RdfBaseQuad, RdfTerm } from "@/parser/rdf-terms.ts";
import type {
  Pattern,
  ReifiedQuad,
  Term as SparqlTerm,
  UpdateOperation,
} from "@/parser/sparql-parser.ts";
import { simplePredicate } from "@/quad-store.ts";

/** holdsTripleTermSubject finds a triple term used as a subject at any depth. */
export function holdsTripleTermSubject(quad: RdfBaseQuad): boolean {
  return (
    quad.subject.termType === "Quad" ||
    (quad.object.termType === "Quad" && holdsTripleTermSubject(quad.object))
  );
}

/**
 * writtenAsSubject reports whether `<<( s p o )>>` is written as a subject in a
 * term. A reified triple (`<< s p o >>`) may be one: its reifier stands there.
 */
function writtenAsSubject(term: SparqlTerm, isSubject: boolean): boolean {
  if (term.termType !== "Quad") {
    return false;
  }
  const quad = term as ReifiedQuad;
  return (
    (isSubject && quad.tripleTerm === true) ||
    writtenAsSubject(quad.subject, true) ||
    writtenAsSubject(quad.object, false)
  );
}

/**
 * rejectTripleTermSubjects throws if an INSERT DATA in the request writes a
 * triple term as a subject. It runs before any operation, so nothing is
 * changed. DELETE DATA still takes one, to remove triples a store already holds.
 */
export function rejectTripleTermSubjects(operations: UpdateOperation[]): void {
  for (const operation of operations) {
    if (operation.updateType !== "insert") {
      continue;
    }
    for (const pattern of operation.insert ?? []) {
      for (const triple of templateTriples(pattern)) {
        if (
          writtenAsSubject(triple.subject, true) ||
          writtenAsSubject(triple.object, false)
        ) {
          throw new Error(
            "INSERT DATA cannot use a triple term as a subject: RDF 1.2 allows a triple term only as an object",
          );
        }
      }
    }
  }
}

/** Fit says whether template terms make a triple, and if not, why. */
type Fit = "fits" | "skipped" | "tripleTermSubject";

/** fitOf judges one template triple, or triple term, against one solution. */
function fitOf(
  subject: SparqlTerm,
  predicate: SparqlTerm,
  object: SparqlTerm,
  binding: TermBinding,
): Fit {
  const terms: RdfTerm[] = [];
  let fit: Fit = "fits";
  for (const term of [subject, predicate, object]) {
    const value = term.termType === "Variable" ? binding[term.value] : term;
    if (value === undefined) {
      return "skipped";
    }
    if (term.termType === "Quad") {
      const inner = fitOf(term.subject, term.predicate, term.object, binding);
      if (inner === "skipped") {
        return "skipped";
      }
      fit = inner === "fits" ? fit : inner;
    }
    terms.push(value);
  }
  if (terms[0].termType === "Literal" || terms[1].termType !== "NamedNode") {
    return "skipped";
  }
  return terms[0].termType === "Quad" ? "tripleTermSubject" : fit;
}

/**
 * insertsLostBy returns the solutions for which an INSERT template leaves out a
 * triple only because its subject would be a triple term. Few solutions bind a
 * triple term, so the templates are judged for those alone, unless one of them
 * writes a triple term itself.
 */
export function insertsLostBy(
  patterns: Pattern[],
  bindings: TermBinding[],
): Set<TermBinding> {
  const templates = patterns.map((pattern) => ({
    graph: pattern.type === "graph" ? pattern.name : null,
    triples: expandReifiedTriples(templateTriples(pattern)),
  }));
  const writesTripleTerm = templates.some(({ triples }) =>
    triples.some(
      (triple) =>
        triple.subject.termType === "Quad" || triple.object.termType === "Quad",
    ),
  );
  const lost = new Set<TermBinding>();
  for (const binding of bindings) {
    if (
      !writesTripleTerm &&
      !Object.keys(binding).some((name) => binding[name]?.termType === "Quad")
    ) {
      continue;
    }
    for (const { graph, triples } of templates) {
      if (graph !== null && templateGraph(graph, binding) === null) {
        continue;
      }
      for (const { subject, predicate, object } of triples) {
        if (
          fitOf(subject, simplePredicate(predicate), object, binding) ===
          "tripleTermSubject"
        ) {
          lost.add(binding);
        }
      }
    }
  }
  return lost;
}

/**
 * lostReplacementError is the error for an update that would delete a triple
 * with a triple term subject and leave out what the same solution inserts.
 */
export function lostReplacementError(): Error {
  return new Error(
    "This DELETE/INSERT would lose data: it deletes a triple whose subject is a triple term, and cannot insert its replacement, because RDF 1.2 allows a triple term only as an object. Nothing was changed by it. To remove such triples, delete them without an INSERT",
  );
}
