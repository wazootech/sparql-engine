// reads-narrowly.ts looks up the optional readsNarrowly method. Finding it is
// inherently dynamic (any RDF/JS source may have it), so scriptc replaces this
// module with reads-narrowly.native.ts (cli/tsconfig.json).
import type { RdfQuad, RdfSource } from "@/parser/rdf-terms.ts";
import type { ReadsNarrowlyHook } from "@/store/reads-narrowly-hook.ts";

/** hasReadsNarrowly reports whether the store has the method. */
export function hasReadsNarrowly(store: RdfSource<RdfQuad>): boolean {
  return typeof (store as ReadsNarrowlyHook).readsNarrowly === "function";
}

/**
 * askReadsNarrowly asks the store. It never rejects: a store that cannot answer
 * is read once in full, which gives the same results at a known cost.
 */
export async function askReadsNarrowly(
  store: RdfSource<RdfQuad>,
): Promise<boolean> {
  try {
    return (await (store as ReadsNarrowlyHook).readsNarrowly?.()) === true;
  } catch {
    return false;
  }
}
