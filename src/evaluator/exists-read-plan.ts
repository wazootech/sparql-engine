import {
  type ExistsScan,
  sameScanGraph,
  wholeGraph,
  widestScans,
} from "@/evaluator/exists-scan.ts";
import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";

/** isOpenScan reports whether a scan names neither a subject nor an object. */
export function isOpenScan(scan: ExistsScan): boolean {
  return scan.subject === null && scan.object === null;
}

/**
 * planExistsReads returns the scans to run, given those that were run before.
 *
 * Some stores have no cheap way to read a predicate or a graph: D1RdfjsStore
 * walks the whole world for each scan without a subject or an object, and bills
 * every row it passes. So two such scans cost more there than one read of
 * everything, which is what EXISTS used to do. This makes that one read
 * instead: of the graph that the scans share, or else of the dataset. An
 * earlier open scan that a store with a version kept counts as well, or each
 * new predicate would be another walk. The rule can be relaxed once every
 * store reads a predicate cheaply.
 */
export function planExistsReads(
  scans: ExistsScan[],
  earlier: ExistsScan[],
  limits?: ExecutionLimits,
): ExistsScan[] {
  const open = scans.filter(isOpenScan);
  const again = earlier.some(isOpenScan);
  if (open.length === 0 || (open.length === 1 && !again)) {
    return scans;
  }
  const shared = !again && open.every((scan) => sameScanGraph(scan, open[0]));
  const everything = wholeGraph(shared ? open[0].graph : null);
  return widestScans([everything, ...scans], limits);
}
