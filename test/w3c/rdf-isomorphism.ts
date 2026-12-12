import type * as rdfjs from "@rdfjs/types";
import { canonicalizeRdfTerm } from "@/term/mod.ts";
import {
  type CanonicalTerm,
  canonicalizeBnodes,
  isomorphicMultiset,
  multisetEqual,
} from "./compare.ts";

/* ------------------------------------------------------------------ */
/* Quad-set isomorphism (Weisfeiler-Lehman blank-node canonicalization). */
/* ------------------------------------------------------------------ */

/** Canonical record for one quad: [subject, predicate, object, graph]. */
type QuadRecord = [CanonicalTerm, CanonicalTerm, CanonicalTerm, CanonicalTerm];

function quadRecords(quads: rdfjs.Quad[]): QuadRecord[] {
  return quads.map((q) => [
    canonicalizeRdfTerm(q.subject),
    canonicalizeRdfTerm(q.predicate),
    canonicalizeRdfTerm(q.object),
    canonicalizeRdfTerm(q.graph),
  ]);
}

/** quadSetsIsomorphic compares quad sets up to blank-node relabeling. */
export function quadSetsIsomorphic(a: rdfjs.Quad[], b: rdfjs.Quad[]): boolean {
  if (a.length !== b.length) return false;
  return isomorphicMultiset(quadRecords(a), quadRecords(b));
}

/**
 * quadSetsIsomorphicAsSets returns true when two quad lists are equal as RDF graphs (duplicate triples
 * collapsed) up to blank-node relabeling. W3C `.nt`/`.nq` reference results
 * serialize the RDF graph as a set, so a statement repeated in the input
 * appears once; this comparison matches that semantics.
 */
export function quadSetsIsomorphicAsSets(
  a: rdfjs.Quad[],
  b: rdfjs.Quad[],
): boolean {
  return multisetEqual(
    [...new Set(canonicalizeBnodes(quadRecords(a)))],
    [...new Set(canonicalizeBnodes(quadRecords(b)))],
  );
}
