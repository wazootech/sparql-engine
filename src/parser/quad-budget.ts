import type { RdfTerm } from "@/parser/rdf-terms.ts";
import { QuadLimitError } from "@/quad-limit-error.ts";

/**
 * quadBudget is how many quads the parse in progress may make, and how many it
 * has made. Like `turtleContext`, it is reset before each document.
 */
const quadBudget = { max: Infinity, used: 0, openTripleTerms: 0 };

/**
 * TRIPLE_TERM_DEPTH is how deep triple terms may be in each other when there is
 * a limit on the quads. They are all part of one quad, so that doesn't stop them.
 */
const TRIPLE_TERM_DEPTH = 1_000;

/** resetQuadBudget starts a document that may hold `max` quads. */
export function resetQuadBudget(max: number): undefined {
  quadBudget.max = max;
  quadBudget.used = 0;
  quadBudget.openTripleTerms = 0;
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
