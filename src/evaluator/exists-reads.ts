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
import type { ExistsSnapshot } from "@/evaluator/exists-scope.ts";
import type { RdfQuad, RdfSource } from "@/parser/rdf-terms.ts";
import { buildQuadIndex, matchQuads, storeVersion } from "@/quad-store.ts";
import { storeKindOf } from "@/store-kind.ts";
import { quadDedupKey } from "@/term/quad-narrow.ts";

/** MAX_KEPT_SCANS bounds what a store with a version keeps between requests. */
const MAX_KEPT_SCANS = 256;

/** ScanResult is a scan with the quads it returned. */
interface ScanResult {
  scan: ExistsScan;
  quads: RdfQuad[];
}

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
    // Another request may see a newer version and replace the results while
    // these scans run. They then stay with the older ones.
    const kept = this.results;
    const results = await Promise.all(
      scans.map((scan) => this.read(scan, kept, limits)),
    );
    const used = [...new Set(results)];
    keepResults(kept, used);
    const quads = mergedQuads(used, limits);
    const snapshot: ExistsSnapshot = {
      quads,
      index: buildQuadIndex(quads),
      complete: used.some(({ scan }) => readsEverything(scan)),
    };
    if (this.results === kept) {
      this.latest = { scans: used.map(({ scan }) => scan), snapshot };
    }
    return snapshot;
  }

  private async read(
    scan: ExistsScan,
    kept: ScanResult[],
    limits: ExecutionLimits | undefined,
  ): Promise<ScanResult> {
    const result = kept.find((other) => scanCovers(other.scan, scan));
    if (result !== undefined) {
      return result;
    }
    const { subject, predicate, object, graph } = scan;
    const quads = await matchQuads(
      this.dataset,
      subject,
      predicate,
      object,
      graph,
      limits,
    );
    return { scan, quads };
  }
}

function covered(scan: ExistsScan, scans: ExistsScan[]): boolean {
  return scans.some((other) => scanCovers(other, scan));
}

/** keepResults adds new results and lets go of the oldest ones over the limit. */
function keepResults(kept: ScanResult[], results: ScanResult[]): void {
  for (const result of results) {
    if (!kept.includes(result)) {
      kept.push(result);
    }
  }
  kept.splice(0, Math.max(0, kept.length - MAX_KEPT_SCANS));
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
