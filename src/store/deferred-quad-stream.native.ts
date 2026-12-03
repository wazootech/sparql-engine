import type { RdfQuad, RdfStream } from "@/parser/rdf-terms.ts";

/**
 * deferredQuadStream is unavailable in native builds: the native CLI updates
 * its MemoryStore directly, without a transaction. scriptc maps
 * `@/store/deferred-quad-stream.ts` here via cli/tsconfig.json.
 */
export function deferredQuadStream(
  _quads: Promise<RdfQuad[]>,
): RdfStream<RdfQuad> {
  throw new Error("RDF/JS quad streams are not supported in native builds");
}
