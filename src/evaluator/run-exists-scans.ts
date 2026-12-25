import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { ExistsScan } from "@/evaluator/exists-scan.ts";
import { matchEach } from "@/evaluator/match-each.ts";
import type { RdfQuad, RdfSource } from "@/parser/rdf-terms.ts";

/** ScanResult is a scan with the quads it returned. */
export interface ScanResult {
  scan: ExistsScan;
  quads: RdfQuad[];
}

/** runExistsScans reads the scans, and starts no more once one has failed. */
export async function runExistsScans(
  dataset: RdfSource<RdfQuad>,
  scans: ExistsScan[],
  limits?: ExecutionLimits,
): Promise<ScanResult[]> {
  const results = await matchEach(dataset, scans, limits);
  return scans.map((scan, index) => ({ scan, quads: results[index] }));
}
