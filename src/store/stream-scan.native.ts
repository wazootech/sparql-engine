import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { Lookup, PatternConstants } from "@/evaluator/match-terms.ts";
import type { RdfQuad, RdfSource } from "@/parser/rdf-terms.ts";

/**
 * StreamScan is never used in native builds, which read a MemoryStore only.
 * scriptc maps `@/store/stream-scan.ts` here via cli/tsconfig.json.
 */
export class StreamScan {
  public quads: RdfQuad[] = [];
  public done = true;
  public declined = false;
  public onPage: (() => void) | null = null;

  public constructor(
    _store: RdfSource<RdfQuad>,
    _constants: PatternConstants,
    _lookup: Lookup | null,
    _page: number,
    _limits?: ExecutionLimits,
  ) {
    // PatternSource makes one for every pattern, and never reads it.
  }

  public readTo(_most: number): Promise<void> {
    throw new Error("Native builds read a MemoryStore only");
  }

  public close(): void {}
}
