import type {
  RdfQuad,
  RdfSource,
  RdfStream,
  RdfTerm,
} from "@/parser/rdf-terms.ts";
import { datasetStoreOf } from "@/quad-store.ts";
import { matchAnyViaStore } from "@/store/match-any.ts";
import { sameRdfTerm } from "@/term/mod.ts";

/** Position is where a pattern has the terms to look up. */
export type Position = "subject" | "object";

/** PatternConstants are the terms that a pattern gives, with null for variables. */
export interface PatternConstants {
  readonly subject: RdfTerm | null;
  readonly predicate: RdfTerm | null;
  readonly object: RdfTerm | null;
  readonly graph: RdfTerm;
}

/** Lookup is the known terms of one position of a pattern. */
export interface Lookup {
  readonly position: Position;
  readonly terms: RdfTerm[];
}

/**
 * openLookup asks a store with matchAny() for the quads of a pattern that have one
 * of the terms of a lookup. It gives null if the store declines.
 */
export function openLookup(
  store: RdfSource<RdfQuad>,
  { subject, predicate, object, graph }: PatternConstants,
  { position, terms }: Lookup,
): RdfStream<RdfQuad> | null {
  return matchAnyViaStore(
    datasetStoreOf(store),
    position === "subject" ? terms : listOf(subject),
    predicate,
    position === "object" ? terms : listOf(object),
    graph,
  );
}

/** hasConstants tells whether a quad has the constants of a pattern. */
export function hasConstants(
  { subject, predicate, object, graph }: PatternConstants,
  quad: RdfQuad,
): boolean {
  return (
    isOrAny(subject, quad.subject) &&
    isOrAny(predicate, quad.predicate) &&
    isOrAny(object, quad.object) &&
    sameRdfTerm(graph, quad.graph)
  );
}

function isOrAny(wanted: RdfTerm | null, term: RdfTerm): boolean {
  return wanted === null || sameRdfTerm(wanted, term);
}

/** listOf puts a constant in a list, and leaves null, for any term, as it is. */
function listOf(term: RdfTerm | null): RdfTerm[] | null {
  return term === null ? null : [term];
}
