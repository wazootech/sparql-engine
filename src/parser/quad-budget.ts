import type { RdfTerm } from "@/parser/rdf-terms.ts";
import { QuadLimitError } from "@/quad-limit-error.ts";

/**
 * quadBudget is how many quads the parse in progress may make, and how many it
 * has made. Like `turtleContext`, it is reset before each document.
 */
const quadBudget = { max: Infinity, used: 0, openTripleTerms: 0, iriText: 0 };

/**
 * TRIPLE_TERM_DEPTH is how deep triple terms may be in each other when there is
 * a limit on the quads. They are all part of one quad, so that doesn't stop them.
 */
const TRIPLE_TERM_DEPTH = 1_000;

/**
 * IRI_TEXT is how many characters all IRIs together may have when there is a
 * limit on the quads. A long base or prefix makes each short name a long IRI,
 * and a relative IRI counts its base too, because resolving it reads the base.
 */
const IRI_TEXT = 20_000_000;

/**
 * GLUED_BOOLEANS finds booleans and numbers that follow each other without a
 * space, as in `true1false`. For each one the lexer reads the rest of the run,
 * to see whether it is a prefix.
 */
const GLUED_BOOLEANS = /(?:(?:true|false)[-+.0-9eE]*){100}/;

/** resetQuadBudget starts a document that may hold `max` quads. */
export function resetQuadBudget(max: number, text: string): undefined {
  if (max !== Infinity && GLUED_BOOLEANS.test(text)) {
    throw new Error("Too many booleans follow each other without a space");
  }
  quadBudget.max = max;
  quadBudget.used = 0;
  quadBudget.openTripleTerms = 0;
  quadBudget.iriText = 0;
}

/** countQuads counts quads, and stops the parse when there are too many. */
export function countQuads(quads: number): undefined {
  quadBudget.used += quads;
  if (quadBudget.used > quadBudget.max) {
    throw new QuadLimitError(quadBudget.max);
  }
}

/**
 * limitNesting stops a parse that is too deep in lists or blank nodes. Their
 * quads are made when they close, one or more for each except the outermost.
 */
export function limitNesting(depth: number): undefined {
  if (depth > quadBudget.max + 1) {
    throw new QuadLimitError(quadBudget.max);
  }
}

/** openTripleTerm enters `<<( s p o )>>`, and stops a parse that is too deep. */
export function openTripleTerm(): undefined {
  quadBudget.openTripleTerms++;
  if (
    quadBudget.max !== Infinity &&
    quadBudget.openTripleTerms > TRIPLE_TERM_DEPTH
  ) {
    throw new Error(
      `Triple terms are more than ${TRIPLE_TERM_DEPTH} levels deep`,
    );
  }
}

/** closeTripleTerm leaves the triple term, and returns it. */
export function closeTripleTerm(term: RdfTerm): RdfTerm {
  quadBudget.openTripleTerms--;
  return term;
}

/** countIri counts the text of a full IRI and its base, and returns the IRI. */
export function countIri(iri: string, base = ""): string {
  quadBudget.iriText += iri.length + base.length;
  if (quadBudget.max !== Infinity && quadBudget.iriText > IRI_TEXT) {
    throw new Error(
      `The IRIs of the document have more than ${IRI_TEXT} characters in full`,
    );
  }
  return iri;
}
