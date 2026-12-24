import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { RdfQuad, RdfTerm } from "@/parser/rdf-terms.ts";
import { sameRdfTerm, termKey } from "@/term/mod.ts";

/**
 * QuadIndex maps each of the three quad positions to the candidate quads
 * carrying that term, enabling O(1) bucket probes per solution. It backs
 * both the BGP hash join and the batched DELETE scans, so both paths probe
 * with identical semantics. A position is indexed when a probe first needs it.
 *
 * Prior art: probing a pre-built positional bucket index instead of
 * re-scanning is the RDF-store index pattern of RDF-3X and Hexastore
 * (every quad is mirrored into per-position indexes so any constrained
 * pattern scans only its bucket), and picking the smallest constrained
 * bucket to probe is System R access-path selection.
 * @see {@link https://doi.org/10.14778/1453856.1453927 Neumann & Weikum, "RDF-3X: A RISC-Style Engine for RDF," PVLDB 1(1), 2008, pp. 647–659}
 * @see {@link https://doi.org/10.14778/1453856.1453965 Weiss, Karras & Bernstein, "Hexastore: Sextuple Indexing for Semantic Web Data Management," PVLDB 1(1), 2008, pp. 1008–1019}
 * @see {@link https://doi.org/10.1145/582095.582099 Selinger et al., "Access Path Selection in a Relational Database Management System," SIGMOD '79, pp. 23–34}
 */
export interface QuadIndex {
  quads: RdfQuad[];
  bySubject: Map<string, RdfQuad[]> | null;
  byPredicate: Map<string, RdfQuad[]> | null;
  byObject: Map<string, RdfQuad[]> | null;
}

/** buildQuadIndex returns an index over candidate quads. */
export function buildQuadIndex(quads: RdfQuad[]): QuadIndex {
  return { quads, bySubject: null, byPredicate: null, byObject: null };
}

/** indexQuads buckets quads by the key of the term `termOf` reads. */
function indexQuads(
  quads: RdfQuad[],
  termOf: (quad: RdfQuad) => RdfTerm,
  limits?: ExecutionLimits,
): Map<string, RdfQuad[]> {
  const buckets = new Map<string, RdfQuad[]>();
  limits?.countBytes(16 * quads.length);
  for (const item of quads) {
    const term = termOf(item);
    const size = limits?.termSize(term) ?? 0;
    limits?.countKey(size);
    const key = termKey(term);
    const bucket = buckets.get(key);
    if (bucket) {
      limits?.dropKey(size);
      bucket.push(item);
    } else {
      buckets.set(key, [item]);
    }
  }
  return buckets;
}

/** PROBE_WORK is the work of building a short key and looking for it. */
const PROBE_WORK = 32;

/** addBucket adds the quads of a term, and tells whether there are any. */
function addBucket(
  options: RdfQuad[][],
  buckets: Map<string, RdfQuad[]>,
  term: RdfTerm,
  limits?: ExecutionLimits,
): boolean {
  limits?.countWork(PROBE_WORK);
  const bucket = buckets.get(termKey(term));
  if (bucket === undefined) {
    return false;
  }
  options.push(bucket);
  return true;
}

/**
 * probeQuadIndex narrows candidate quads to those matching the resolved
 * positions (null = unconstrained). It starts from the smallest bucket for a
 * constrained position and filters the rest positionally with sameRdfTerm,
 * so the result contains exactly the quads matching every constrained
 * position. When nothing is constrained, all candidates are returned.
 */
export function probeQuadIndex(
  index: QuadIndex,
  candidates: RdfQuad[],
  subject: RdfTerm | null,
  predicate: RdfTerm | null,
  object: RdfTerm | null,
  limits?: ExecutionLimits,
): RdfQuad[] {
  const size =
    (limits?.termSize(subject) ?? 0) +
    (limits?.termSize(predicate) ?? 0) +
    (limits?.termSize(object) ?? 0);
  limits?.countWork(1 + size / 16);
  const bucket = smallestBucket(index, subject, predicate, object, limits);
  if (bucket === null) {
    return candidates;
  }
  limits?.countWork(bucket.length * (1 + size / 256));
  return bucket.filter(
    (item) =>
      (subject === null || sameRdfTerm(item.subject, subject)) &&
      (predicate === null || sameRdfTerm(item.predicate, predicate)) &&
      (object === null || sameRdfTerm(item.object, object)),
  );
}

/**
 * smallestBucket returns the fewest quads that one constrained position gives,
 * or null when none is constrained.
 */
export function smallestBucket(
  index: QuadIndex,
  subject: RdfTerm | null,
  predicate: RdfTerm | null,
  object: RdfTerm | null,
  limits?: ExecutionLimits,
): RdfQuad[] | null {
  const options: RdfQuad[][] = [];
  // Nothing matches once one position has no quads, so the others need no key.
  if (subject !== null) {
    index.bySubject ??= indexQuads(index.quads, (q) => q.subject, limits);
    if (!addBucket(options, index.bySubject, subject, limits)) {
      return [];
    }
  }
  if (object !== null) {
    index.byObject ??= indexQuads(index.quads, (q) => q.object, limits);
    if (!addBucket(options, index.byObject, object, limits)) {
      return [];
    }
  }
  if (predicate !== null) {
    index.byPredicate ??= indexQuads(index.quads, (q) => q.predicate, limits);
    if (!addBucket(options, index.byPredicate, predicate, limits)) {
      return [];
    }
  }
  options.sort((a, b) => a.length - b.length);
  return options.length === 0 ? null : options[0];
}
