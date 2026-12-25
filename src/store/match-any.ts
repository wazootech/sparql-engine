// match-any.ts looks up the optional matchAny method. Finding it is inherently
// dynamic (any RDF/JS source may have it), so scriptc replaces this module with
// match-any.native.ts (cli/tsconfig.json).
import type {
  RdfQuad,
  RdfSource,
  RdfStream,
  RdfTerm,
} from "@/parser/rdf-terms.ts";
import type { MatchAnyHook } from "@/store/match-any-hook.ts";

/** hasMatchAny reports whether the store has the method. */
export function hasMatchAny(store: RdfSource<RdfQuad>): boolean {
  return typeof (store as MatchAnyHook).matchAny === "function";
}

/** matchAnyViaStore asks the store, or returns null if it has no answer. */
export function matchAnyViaStore(
  store: RdfSource<RdfQuad>,
  subjects: RdfTerm[] | null,
  predicate: RdfTerm | null,
  objects: RdfTerm[] | null,
  graph: RdfTerm | null,
): RdfStream<RdfQuad> | null {
  const hook = store as MatchAnyHook;
  return hook.matchAny?.(subjects, predicate, objects, graph) ?? null;
}
