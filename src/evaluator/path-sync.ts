import { CountedKeys } from "@/evaluator/counted-keys.ts";
import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { RdfQuad, RdfTerm } from "@/parser/rdf-terms.ts";
import { sameRdfTerm } from "@/term/mod.ts";

/* ------------------------------------------------------------------ */
/* Synchronous path evaluation over a pre-materialized quad array     */
/* (the EXISTS hooks' drained store snapshot).                        */
/* ------------------------------------------------------------------ */

/**
 * matchQuadsSync filters a pre-materialized quad array (already scoped to a
 * single graph) by a triple pattern — the synchronous counterpart to
 * matchQuads, used by the EXISTS hooks which operate on the drained snapshot
 * instead of issuing stream matches.
 */
export function matchQuadsSync(
  candidates: RdfQuad[],
  s: RdfTerm | null,
  p: RdfTerm | null,
  o: RdfTerm | null,
): RdfQuad[] {
  return candidates.filter(
    (quad) =>
      (s === null || sameRdfTerm(quad.subject, s)) &&
      (p === null || sameRdfTerm(quad.predicate, p)) &&
      (o === null || sameRdfTerm(quad.object, o)),
  );
}

/**
 * graphNodesSync returns every term appearing as a subject or object of any
 * candidate quad — the node set the reflexive path forms (? and *) are
 * defined over, restricted to the EXISTS snapshot's graph scope.
 */
export function graphNodesSync(
  candidates: RdfQuad[],
  limits?: ExecutionLimits,
): RdfTerm[] {
  const seen = new CountedKeys(limits);
  const nodes: RdfTerm[] = [];
  for (const quad of candidates) {
    for (const term of [quad.subject, quad.object]) {
      if (seen.addTerm(term)) {
        nodes.push(term);
      }
    }
  }
  return nodes;
}
