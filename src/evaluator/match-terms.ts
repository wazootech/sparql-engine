import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { RdfQuad, RdfSource, RdfTerm } from "@/parser/rdf-terms.ts";
import { datasetStoreOf } from "@/quad-store.ts";
import { drainStream } from "@/quad-store-stream.ts";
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

/**
 * matchTerms asks a store with matchAny() for the quads of a pattern that have one
 * of the terms at a position. It gives null if the store declines.
 */
export async function matchTerms(
  store: RdfSource<RdfQuad>,
  { subject, predicate, object, graph }: PatternConstants,
  position: Position,
  terms: RdfTerm[],
  limits?: ExecutionLimits,
): Promise<RdfQuad[] | null> {
  const quads = await drainStream(
    () =>
      matchAnyViaStore(
        datasetStoreOf(store),
        position === "subject" ? terms : listOf(subject),
        predicate,
        position === "object" ? terms : listOf(object),
        graph,
      ),
    limits,
  );
  if (quads === null) {
    return null;
  }
  // The store may add quads, and nothing after this checks the constants.
  return quads.filter(
    (quad) =>
      isOrAny(subject, quad.subject) &&
      isOrAny(predicate, quad.predicate) &&
      isOrAny(object, quad.object) &&
      sameRdfTerm(graph, quad.graph),
  );
}

function isOrAny(wanted: RdfTerm | null, term: RdfTerm): boolean {
  return wanted === null || sameRdfTerm(wanted, term);
}

/** listOf puts a constant in a list, and leaves null, for any term, as it is. */
function listOf(term: RdfTerm | null): RdfTerm[] | null {
  return term === null ? null : [term];
}
