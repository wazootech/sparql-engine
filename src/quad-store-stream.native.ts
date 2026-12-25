import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type {
  RdfQuad,
  RdfSource,
  RdfStream,
  RdfTerm,
} from "@/parser/rdf-terms.ts";

/**
 * Native builds never call this: matchQuads resolves through MemoryStore only.
 * scriptc maps `@/quad-store-stream.ts` here via cli/tsconfig.json.
 */
export function matchQuadsViaStream(
  _store: RdfSource<RdfQuad>,
  _subject: RdfTerm | null,
  _predicate: RdfTerm | null,
  _object: RdfTerm | null,
  _graph: RdfTerm | null,
  _limits?: ExecutionLimits,
  _most?: number,
): Promise<RdfQuad[]> {
  throw new Error(
    "matchQuads requires a MemoryStore-backed source in native builds",
  );
}

/** anyQuadViaStream is never called in native builds, like matchQuadsViaStream. */
export function anyQuadViaStream(
  _store: RdfSource<RdfQuad>,
  _graph: RdfTerm,
  _accept: (quad: RdfQuad) => boolean,
  _limits?: ExecutionLimits,
): Promise<boolean> {
  throw new Error(
    "anyQuadViaStream requires a MemoryStore-backed source in native builds",
  );
}

/** drainStream is never called in native builds, like matchQuadsViaStream. */
export function drainStream(
  _open: () => RdfStream<RdfQuad> | null,
  _limits?: ExecutionLimits,
  _most?: number,
): Promise<RdfQuad[] | null> {
  throw new Error(
    "drainStream requires a MemoryStore-backed source in native builds",
  );
}
