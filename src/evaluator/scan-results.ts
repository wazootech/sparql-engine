import { CountedKeys } from "@/evaluator/counted-keys.ts";
import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import { isOpenScan } from "@/evaluator/exists-read-plan.ts";
import { scanCovers, scansOverlap } from "@/evaluator/exists-scan.ts";
import type { ScanResult } from "@/evaluator/run-exists-scans.ts";
import type { RdfQuad } from "@/parser/rdf-terms.ts";
import { quadDedupKey } from "@/term/quad-narrow.ts";

/** MAX_KEPT_SCANS bounds what a store with a version keeps between requests. */
const MAX_KEPT_SCANS = 256;

/** newest drops the oldest results over the limit, but no open scan. */
export function newest(results: ScanResult[]): ScanResult[] {
  const extra = results.length - MAX_KEPT_SCANS;
  return results.filter(
    ({ scan }, index) => index >= extra || isOpenScan(scan),
  );
}

/** withoutCovered drops the results that the others hold too. */
export function withoutCovered(
  results: ScanResult[],
  others: ScanResult[],
): ScanResult[] {
  return results.filter(
    ({ scan }) => !others.some((other) => scanCovers(other.scan, scan)),
  );
}

/** mergedQuads joins the results, with a quad that two scans returned only once. */
export function mergedQuads(
  results: ScanResult[],
  limits: ExecutionLimits | undefined,
): RdfQuad[] {
  if (results.length === 1) {
    return results[0].quads;
  }
  limits?.countWork(results.length * results.length);
  const overlap = results.some(({ scan }, index) =>
    results.slice(index + 1).some((other) => scansOverlap(scan, other.scan)),
  );
  const quads = results.flatMap((result) => result.quads);
  limits?.countBytes(8 * quads.length);
  if (!overlap) {
    return quads;
  }
  const seen = new CountedKeys(limits);
  return quads.filter((item) =>
    seen.add(limits?.quadSize(item) ?? 0, () => quadDedupKey(item)),
  );
}
