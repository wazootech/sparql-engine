import type { RdfQuad, RdfStream, RdfTerm } from "@/parser/rdf-terms.ts";

/**
 * MatchAnyHook is the optional store capability that lets a join look up only
 * the facts it needs, instead of reading every fact that a pattern matches.
 *
 * `matchAny` is match() with a list of subjects and of objects: it streams the
 * quads whose subject and object are each in their list, or any if the list is
 * null. The engine passes at most MAX_LOOKUP_TERMS terms, each once, never an
 * empty list, a literal as a subject, or a triple term in a list of several. A
 * database should answer in a few queries, not in one for each term.
 *
 * The stream may also hold quads that don't match, as the engine checks each,
 * but it must hold every quad that does, once. A store that would read more than
 * match() does for the pattern can return null, and the engine then calls
 * match(). So does the engine for a store without the method.
 */
export type MatchAnyHook = {
  matchAny?(
    subjects: RdfTerm[] | null,
    predicate: RdfTerm | null,
    objects: RdfTerm[] | null,
    graph: RdfTerm | null,
  ): RdfStream<RdfQuad> | null;
};
