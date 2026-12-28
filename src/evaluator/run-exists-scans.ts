import type { ExistsScan } from "@/evaluator/exists-scan.ts";
import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { RdfQuad, RdfSource } from "@/parser/rdf-terms.ts";
import { matchQuads } from "@/quad-store.ts";

/** ScanResult is a scan with the quads it returned. */
export interface ScanResult {
  scan: ExistsScan;
  quads: RdfQuad[];
}

/**
 * MAX_CONCURRENT_SCANS is how many scans of one snapshot run at the same time.
 * A Worker can have six connections open, to D1 or anything else, and a query
 * can have hundreds of scans, so this leaves some for the rest of the request.
 */
const MAX_CONCURRENT_SCANS = 4;

/** runExistsScans reads the scans, and starts no more once one has failed. */
export async function runExistsScans(
  dataset: RdfSource<RdfQuad>,
  scans: ExistsScan[],
  limits?: ExecutionLimits,
): Promise<ScanResult[]> {
  const results: ScanResult[] = [];
  let next = 0;
  const runInTurn = async (): Promise<void> => {
    while (next < scans.length) {
      const scan = scans[next++];
      const { subject, predicate, object, graph } = scan;
      try {
        const quads = await matchQuads(
          dataset,
          subject,
          predicate,
          object,
          graph,
          limits,
        );
        results.push({ scan, quads });
      } catch (error) {
        next = scans.length;
        throw error;
      }
    }
  };
  const lanes = Math.min(MAX_CONCURRENT_SCANS, scans.length);
  await Promise.all(Array.from({ length: lanes }, runInTurn));
  return results;
}
