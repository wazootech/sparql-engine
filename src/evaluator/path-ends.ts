import type { RdfTerm } from "@/parser/rdf-terms.ts";
import type { Term as SparqlTerm } from "@/parser/sparql-parser.ts";
import { hasQueryVar } from "@/evaluator/scan-entry.ts";
import { sameRdfTerm, sparqlTermToRdfTerm } from "@/term/mod.ts";

/**
 * PathEnds says which ends of one path evaluation are fixed terms of the query
 * rather than variables. A blank node in a query is a variable too (SPARQL 1.1
 * §4.1.4), and so is a triple term that holds one. SPARQL turns a sequence into a join on hidden
 * variables (SPARQL 1.1 §18.2.2.4), and a zero-length path between two
 * variables matches only the terms of the graph (§18.4). So a fixed term that
 * the graph does not hold can't pass through a step whose ends are both
 * variables.
 */
export interface PathEnds {
  /** near is true when the anchor the evaluation starts from is a fixed term. */
  near: boolean;
  /** far is true when the end the evaluation reaches is a fixed term. */
  far: boolean;
}

/**
 * ANCHORED is the ends of a path from a fixed term to a variable: a scan from
 * one fixed end, and the inner path of a closure, which SPARQL evaluates from
 * each node it reaches (§18.4, ALP).
 */
export const ANCHORED: PathEnds = { near: true, far: false };

/**
 * sequenceEnds returns the ends of step `index` of a `count`-step sequence.
 * Only the first step keeps the near end and only the last keeps the far end;
 * the ends between steps are hidden variables.
 */
export function sequenceEnds(
  ends: PathEnds,
  index: number,
  count: number,
): PathEnds {
  return {
    near: index === 0 && ends.near,
    far: index === count - 1 && ends.far,
  };
}

/**
 * PathOrigin is the fixed term a scan starts from. Only it can be missing from
 * the graph: every other node a path reaches comes from an edge. `inGraph` is
 * worked out on first use.
 */
export interface PathOrigin {
  term: RdfTerm;
  inGraph?: boolean;
}

/**
 * needsGraphCheck reports whether a step must make sure the graph holds its
 * anchor: both of its ends are variables and the anchor is the scan's origin.
 * The caller records the answer in `inGraph`.
 */
export function needsGraphCheck(
  origin: PathOrigin | undefined,
  term: RdfTerm,
  ends: PathEnds,
): origin is PathOrigin {
  return (
    origin !== undefined &&
    !ends.near &&
    !ends.far &&
    sameRdfTerm(origin.term, term)
  );
}

/**
 * pathOrigin returns the origin of a scan over a path pattern: its subject when
 * that is fixed, else its object when that is fixed, else none.
 */
export function pathOrigin(
  subject: SparqlTerm,
  object: SparqlTerm,
): PathOrigin | undefined {
  if (!hasQueryVar(subject)) {
    return { term: sparqlTermToRdfTerm(subject) };
  }
  if (!hasQueryVar(object)) {
    return { term: sparqlTermToRdfTerm(object) };
  }
  return undefined;
}
