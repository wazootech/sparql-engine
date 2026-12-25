import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import {
  type ExistsScan,
  readsEverything,
  scanCovers,
  wholeGraph,
  widestScans,
} from "@/evaluator/exists-scan.ts";
import { planExistsReads } from "@/evaluator/exists-read-plan.ts";
import type { ExistsSnapshot } from "@/evaluator/exists-scope.ts";
import {
  runExistsScans,
  type ScanResult,
} from "@/evaluator/run-exists-scans.ts";
import {
  mergedQuads,
  newest,
  withoutCovered,
} from "@/evaluator/scan-results.ts";
import type { RdfQuad, RdfSource } from "@/parser/rdf-terms.ts";
import { buildQuadIndex, storeVersion } from "@/quad-store.ts";
import { storeKindOf } from "@/store-kind.ts";
import { askReadsNarrowly, hasReadsNarrowly } from "@/store/reads-narrowly.ts";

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
  private narrow: boolean | null = null;

  public constructor(private readonly dataset: RdfSource<RdfQuad>) {}

  /** kept returns the last snapshot, or null if the store changed since. */
  public kept(): ExistsSnapshot | null {
    this.currentVersion();
    return this.latest?.snapshot ?? null;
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
    let scans = this.scansOf(collectScans, limits);
    if (this.mustAsk(scans) && !(await this.ask())) {
      scans = [wholeGraph(null)];
    }
    const version = this.currentVersion();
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

  /**
   * readsNarrowly tells whether the store answers narrow scans cheaply. It is
   * also true when nothing is left to read, without asking.
   */
  public async readsNarrowly(
    collectScans: () => ExistsScan[],
    limits?: ExecutionLimits,
  ): Promise<boolean> {
    return (
      !hasReadsNarrowly(this.dataset) ||
      !this.mustAsk(this.scansOf(collectScans, limits)) ||
      (await this.ask())
    );
  }

  /** storeReadsNarrowly asks the store the same for reads outside EXISTS. */
  public async storeReadsNarrowly(): Promise<boolean> {
    this.currentVersion();
    return !hasReadsNarrowly(this.dataset) || (await this.ask());
  }

  private scansOf(
    collectScans: () => ExistsScan[],
    limits: ExecutionLimits | undefined,
  ): ExistsScan[] {
    return storeKindOf(this.dataset) === "memory"
      ? [wholeGraph(null)]
      : widestScans(collectScans(), limits);
  }

  /** currentVersion forgets everything when the store has a new version. */
  private currentVersion(): number | null {
    const version = storeVersion(this.dataset);
    if (version !== this.version) {
      this.version = version;
      this.results = [];
      this.latest = null;
      this.narrow = null;
    }
    return version;
  }

  /** mustAsk reports whether the scans will read from a store that has a say. */
  private mustAsk(scans: ExistsScan[]): boolean {
    this.currentVersion();
    const kept = this.results.map(({ scan }) => scan);
    return (
      hasReadsNarrowly(this.dataset) &&
      scans.some((scan) => !covered(scan, kept))
    );
  }

  /**
   * ask asks the store, or repeats the answer it gave for this version. It does
   * not wait for a question of another request, which may never be answered.
   */
  private async ask(): Promise<boolean> {
    if (this.narrow !== null) return this.narrow;
    const version = this.version;
    const narrow = await askReadsNarrowly(this.dataset);
    if (this.version === version) this.narrow = narrow;
    return narrow;
  }
}

function covered(scan: ExistsScan, scans: ExistsScan[]): boolean {
  return scans.some((other) => scanCovers(other, scan));
}
