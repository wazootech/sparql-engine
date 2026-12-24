// reads-narrowly.native.ts is the scriptc mapping for reads-narrowly.ts
// (cli/tsconfig.json). Native builds have no dynamic store capabilities.
import type { RdfQuad, RdfSource } from "@/parser/rdf-terms.ts";

/** hasReadsNarrowly always reports no method in native builds. */
export function hasReadsNarrowly(_store: RdfSource<RdfQuad>): boolean {
  return false;
}

/** askReadsNarrowly gives the answer of a store without the method. */
export function askReadsNarrowly(_store: RdfSource<RdfQuad>): Promise<boolean> {
  return Promise.resolve(true);
}
