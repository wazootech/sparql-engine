import type {
  RdfQuad,
  RdfSource,
  RdfStream,
  RdfTerm,
} from "@/parser/rdf-terms.ts";
import type { MatchAnyHook } from "@/store/match-any-hook.ts";
import { type MemoryStore, MemoryStream } from "@/store/memory-store.ts";

/* Stores with matchAny(), for the tests that compare lookups with full reads. */

/** lookingUp is a store that returns every quad with one of the values, in any graph. */
export function lookingUp(
  memory: MemoryStore,
): RdfSource<RdfQuad> & MatchAnyHook {
  const has = (terms: RdfTerm[] | null, term: RdfTerm): boolean =>
    terms === null || terms.some(({ value }) => value === term.value);
  return {
    match: (...terms) => memory.match(...terms),
    matchAny: (some, predicate, others): RdfStream<RdfQuad> =>
      new MemoryStream(
        memory
          .getQuads(null, predicate, null, null)
          .filter((it) => has(some, it.subject) && has(others, it.object)),
      ),
  };
}

/** decliningLong is the same store, which declines to look up two terms or more. */
export function decliningLong(
  memory: MemoryStore,
): RdfSource<RdfQuad> & MatchAnyHook {
  const store = lookingUp(memory);
  return {
    ...store,
    matchAny: (some, predicate, others, graph) =>
      Math.max(some?.length ?? 0, others?.length ?? 0) > 1
        ? null
        : (store.matchAny?.(some, predicate, others, graph) ?? null),
  };
}

/** withoutPause is the same store, with streams that can only be closed. */
export function withoutPause(
  memory: MemoryStore,
): RdfSource<RdfQuad> & MatchAnyHook {
  const store = lookingUp(memory);
  return {
    ...store,
    match: (...terms) => {
      const stream = memory.match(...terms);
      return Object.assign(stream, { pause: undefined, resume: undefined });
    },
  };
}
