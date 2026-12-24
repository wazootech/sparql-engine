import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { RdfTerm } from "@/parser/rdf-terms.ts";
import { sameRdfTerm } from "@/term/mod.ts";

/**
 * ExistsScan is one read that EXISTS needs from the store. A null position
 * matches any term, and a null graph matches every graph.
 */
export interface ExistsScan {
  subject: RdfTerm | null;
  predicate: RdfTerm | null;
  object: RdfTerm | null;
  graph: RdfTerm | null;
}

/** wholeGraph is the scan of every quad in a graph, or in the dataset. */
export function wholeGraph(graph: RdfTerm | null): ExistsScan {
  return { subject: null, predicate: null, object: null, graph };
}

/** readsEverything reports whether a scan returns the whole dataset. */
export function readsEverything(scan: ExistsScan): boolean {
  return scanCovers(scan, wholeGraph(null));
}

/** scanCovers reports whether `wide` returns every quad that `narrow` does. */
export function scanCovers(wide: ExistsScan, narrow: ExistsScan): boolean {
  return (
    termCovers(wide.subject, narrow.subject) &&
    termCovers(wide.predicate, narrow.predicate) &&
    termCovers(wide.object, narrow.object) &&
    termCovers(wide.graph, narrow.graph)
  );
}

/** scansOverlap reports whether two scans can return the same quad. */
export function scansOverlap(left: ExistsScan, right: ExistsScan): boolean {
  return (
    termsMeet(left.subject, right.subject) &&
    termsMeet(left.predicate, right.predicate) &&
    termsMeet(left.object, right.object) &&
    termsMeet(left.graph, right.graph)
  );
}

/** sameScanGraph reports whether two scans read the same graph, or both all. */
export function sameScanGraph(left: ExistsScan, right: ExistsScan): boolean {
  return (
    termCovers(left.graph, right.graph) && termCovers(right.graph, left.graph)
  );
}

/** widestScans drops each scan that another one covers. */
export function widestScans(
  scans: ExistsScan[],
  limits?: ExecutionLimits,
): ExistsScan[] {
  let widest: ExistsScan[] = [];
  for (const scan of scans) {
    limits?.countWork(widest.length + 1);
    if (!widest.some((other) => scanCovers(other, scan))) {
      widest = widest.filter((other) => !scanCovers(scan, other));
      widest.push(scan);
    }
  }
  return widest;
}

function termCovers(wide: RdfTerm | null, narrow: RdfTerm | null): boolean {
  return wide === null || (narrow !== null && sameRdfTerm(wide, narrow));
}

function termsMeet(left: RdfTerm | null, right: RdfTerm | null): boolean {
  return left === null || right === null || sameRdfTerm(left, right);
}
