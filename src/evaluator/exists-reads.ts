import { CountedKeys } from "@/evaluator/counted-keys.ts";
import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import {
  type ExistsScan,
  readsEverything,
  scanCovers,
  scansOverlap,
  wholeGraph,
  widestScans,
} from "@/evaluator/exists-scan.ts";
import { isOpenScan, planExistsReads } from "@/evaluator/exists-read-plan.ts";
import type { ExistsSnapshot } from "@/evaluator/exists-scope.ts";
import {
  runExistsScans,
  type ScanResult,
} from "@/evaluator/run-exists-scans.ts";
import type { RdfQuad, RdfSource } from "@/parser/rdf-terms.ts";
import { buildQuadIndex, storeVersion } from "@/quad-store.ts";
import { storeKindOf } from "@/store-kind.ts";
import { quadDedupKey } from "@/term/quad-narrow.ts";

/** MAX_KEPT_SCANS bounds what a store with a version keeps between requests. */
const MAX_KEPT_SCANS = 256;

/**
 * ExistsReads reads what EXISTS needs from one dataset, and each scan once. It
 * lasts as long as the store's version. A store without a version may change
 * unseen, so its reads must serve one request only.
 */
export class ExistsReads {
  private version: number | null = null;
  private results: ScanResult[] = [];
  private latest: { scans: ExistsScan[]; snapshot: ExistsSnapshot } | null =
    null;

  public constructor(private readonly dataset: RdfSource<RdfQuad>) {}

  /** kept returns the last snapshot, or null if the store changed since. */
  public kept(): ExistsSnapshot | null {
    return storeVersion(this.dataset) === this.version
      ? (this.latest?.snapshot ?? null)
      : null;
  }

  /**
   * snapshot returns a snapshot that holds every quad of the scans, and maybe
   * others. A MemoryStore ignores them and gives the whole dataset, which costs
   * it nothing to read and one snapshot then serves every query.
   */
  public async snapshot(
    collectScans: () => ExistsScan[],
    limits?: ExecutionLimits,
  ): Promise<ExistsSnapshot> {
    const version = storeVersion(this.dataset);
    if (version !== this.version) {
      this.version = version;
      this.results = [];
      this.latest = null;
    }
    const scans =
      storeKindOf(this.dataset) === "memory"
        ? [wholeGraph(null)]
        : widestScans(collectScans(), limits);
    const latest = this.latest;
    if (latest !== null && scans.every((scan) => covered(scan, latest.scans))) {
      return latest.snapshot;
    }
    const kept = this.results;
    limits?.countWork(scans.length * kept.length);
    const held = kept.filter(({ scan }) =>
      scans.some((needed) => scanCovers(scan, needed)),
    );
    const missing = scans.filter(
      (scan) => !held.some((other) => scanCovers(other.scan, scan)),
    );
    const planned = planExistsReads(
      missing,
      kept.map(({ scan }) => scan),
    );
    const read = await runExistsScans(this.dataset, planned, limits);
    const used = [...withoutCovered(held, read), ...read];
    // Meanwhile another request may have added results, which stay, or seen a
    // newer version, which these results are too old for.
    const current = this.version === version;
    if (current) {
      const added = withoutCovered(read, this.results);
      this.results = newest([...withoutCovered(this.results, added), ...added]);
    }
    const quads = mergedQuads(used, limits);
    const snapshot: ExistsSnapshot = {
      quads,
      index: buildQuadIndex(quads),
      complete: used.some(({ scan }) => readsEverything(scan)),
      scans: used.map(({ scan }) => scan),
    };
    if (current) {
      this.latest = { scans: used.map(({ scan }) => scan), snapshot };
    }
    return snapshot;
  }
}

function covered(scan: ExistsScan, scans: ExistsScan[]): boolean {
  return scans.some((other) => scanCovers(other, scan));
}

/** newest drops the oldest results over the limit, but no open scan. */
function newest(results: ScanResult[]): ScanResult[] {
  const extra = results.length - MAX_KEPT_SCANS;
  return results.filter(
    ({ scan }, index) => index >= extra || isOpenScan(scan),
  );
}

/** withoutCovered drops the results that the others hold too. */
function withoutCovered(
  results: ScanResult[],
  others: ScanResult[],
): ScanResult[] {
  return results.filter(
    ({ scan }) => !others.some((other) => scanCovers(other.scan, scan)),
  );
}

/** mergedQuads joins the results, with a quad that two scans returned only once. */
function mergedQuads(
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
