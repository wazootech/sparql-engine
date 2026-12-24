import {
  type ExistsScan,
  sameScanGraph,
  wholeGraph,
} from "@/evaluator/exists-scan.ts";

/** isOpenScan reports whether a scan names neither a subject nor an object. */
export function isOpenScan(scan: ExistsScan): boolean {
  return scan.subject === null && scan.object === null;
}

/**
 * planExistsReads returns the scans to run, given those that were run before.
 *
 * Some stores have no cheap way to read a predicate or a graph: D1RdfjsStore
 * walks the whole world for a scan without a subject or an object, and bills
 * every row it passes. Any scan next to such a one would cost more than a
 * single read of everything, which is what EXISTS used to do. So this makes
 * that one read instead: of the graph that the scans share, or else of the
 * dataset. An earlier open scan that a store with a version kept counts as
 * well, or each new predicate would be another walk. The rule can be relaxed
 * once every store reads a predicate cheaply.
 */
export function planExistsReads(
  scans: ExistsScan[],
  earlier: ExistsScan[],
): ExistsScan[] {
  const again = earlier.some(isOpenScan);
  if (!scans.some(isOpenScan) || (scans.length === 1 && !again)) {
    return scans;
  }
  const shared = !again && scans.every((scan) => sameScanGraph(scan, scans[0]));
  return [wholeGraph(shared ? scans[0].graph : null)];
}
