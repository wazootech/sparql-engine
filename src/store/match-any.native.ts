// match-any.native.ts is the scriptc mapping for match-any.ts
// (cli/tsconfig.json). Native builds have no dynamic store capabilities.
import type {
  RdfQuad,
  RdfSource,
  RdfStream,
  RdfTerm,
} from "@/parser/rdf-terms.ts";

/** hasMatchAny always reports no method in native builds. */
export function hasMatchAny(_store: RdfSource<RdfQuad>): boolean {
  return false;
}

/** matchAnyViaStore gives the answer of a store without the method. */
export function matchAnyViaStore(
  _store: RdfSource<RdfQuad>,
  _subjects: RdfTerm[] | null,
  _predicate: RdfTerm | null,
  _objects: RdfTerm[] | null,
  _graph: RdfTerm | null,
): RdfStream<RdfQuad> | null {
  return null;
}
