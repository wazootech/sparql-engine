import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import { NESTED_TRIPLE_SIZE } from "@/evaluator/term-size.ts";
import type { TermBinding } from "@/evaluator/join-bindings.ts";
import type { RdfBaseQuad, RdfTerm } from "@/parser/rdf-terms.ts";
import { DataFactory } from "@/term/data-factory.ts";
import {
  narrowQuadObject,
  narrowQuadPredicate,
  narrowQuadSubject,
} from "@/term/quad-narrow.ts";

const { quad } = DataFactory;

/**
 * substituteTripleTerm evaluates a triple-term expression (`<<( s p o )>>`)
 * against a binding: bound variables are substituted into each position
 * (recursively through nested triple terms), and an unbound variable makes
 * the whole expression an error (undefined).
 */
export function substituteTripleTerm(
  term: RdfBaseQuad,
  binding: TermBinding,
  limits?: ExecutionLimits,
): RdfTerm | undefined {
  const subject = substituteTripleTermPosition(term.subject, binding, limits);
  if (subject === undefined) {
    return undefined;
  }
  const predicate = substituteTripleTermPosition(
    term.predicate,
    binding,
    limits,
  );
  if (predicate === undefined) {
    return undefined;
  }
  const object = substituteTripleTermPosition(term.object, binding, limits);
  if (object === undefined) {
    return undefined;
  }
  return buildTripleTerm(subject, predicate, object, limits);
}

/**
 * buildTripleTerm returns the triple term of three terms, or undefined when one
 * cannot stand in its position (RDF 1.2 allows a triple term only as an object).
 * Building it copies the triple terms inside, so it counts in full first.
 */
export function buildTripleTerm(
  subject: RdfTerm,
  predicate: RdfTerm,
  object: RdfTerm,
  limits?: ExecutionLimits,
): RdfBaseQuad | undefined {
  if (subject.termType === "Quad") {
    return undefined;
  }
  if (limits?.measures === true) {
    limits.countText(
      NESTED_TRIPLE_SIZE +
        limits.termSize(subject) +
        limits.termSize(predicate) +
        limits.termSize(object),
    );
  }
  const subjectArm = narrowQuadSubject(subject);
  const predicateArm = narrowQuadPredicate(predicate);
  const objectArm = narrowQuadObject(object);
  if (
    subjectArm === undefined ||
    predicateArm === undefined ||
    objectArm === undefined
  ) {
    return undefined;
  }
  return quad(subjectArm, predicateArm, objectArm);
}

function substituteTripleTermPosition(
  term: RdfTerm,
  binding: TermBinding,
  limits?: ExecutionLimits,
): RdfTerm | undefined {
  if (term.termType === "Variable") {
    return binding[term.value];
  }
  if (term.termType === "Quad") {
    return substituteTripleTerm(term, binding, limits);
  }
  return term;
}
