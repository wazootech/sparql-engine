import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { ScanEntry } from "@/evaluator/join-bindings.ts";
import type { KnownTerms } from "@/evaluator/known-terms.ts";
import type { PatternStart } from "@/evaluator/pattern-start.ts";
import {
  getQueryVarName,
  isQueryVar,
  patternConstant,
} from "@/evaluator/scan-entry.ts";
import { READ_WORK, SCAN_WORK } from "@/evaluator/term-size.ts";
import type { RdfQuad, RdfSource, RdfTerm } from "@/parser/rdf-terms.ts";
import {
  datasetStoreOf,
  matchQuads,
  resolveGraphScope,
  simplePredicate,
} from "@/quad-store.ts";
import { drainStream } from "@/quad-store-stream.ts";
import { storeKindOf } from "@/store-kind.ts";
import { matchAnyViaStore } from "@/store/match-any.ts";
import { sameRdfTerm } from "@/term/mod.ts";

/**
 * MAX_LOOKUP_TERMS is the most terms that a join asks a store with matchAny()
 * for. Each costs at least an index search there, so with more of them reading
 * the whole pattern can be cheaper.
 */
export const MAX_LOOKUP_TERMS = 5000;

/**
 * mostTerms is how many terms to look up at most, rather than read the whole
 * pattern. In memory, where its size is known, looking up a term counts as much
 * work as reading SCAN_WORK / READ_WORK quads.
 */
export function mostTerms(size: number | null): number {
  return size === null
    ? MAX_LOOKUP_TERMS
    : Math.floor((size * READ_WORK) / SCAN_WORK);
}

/**
 * OBJECT_COST is how many subjects one object counts as. A subject has a few
 * quads with a predicate, but an object, such as a class, can have thousands.
 */
const OBJECT_COST = 10;

/** lookupCost ranks lookups by how much they are likely to read. */
export function lookupCost({ position, terms }: Lookup): number {
  return terms.length * (position === "object" ? OBJECT_COST : 1);
}

/** Lookup is the known terms of one position of a pattern. */
export interface Lookup {
  readonly position: "subject" | "object";
  readonly terms: RdfTerm[];
}

/**
 * lookupFor returns the known terms for the subject or the object of a long
 * pattern, whichever costs less, or null if either can be anything or there are
 * too many to look up.
 */
export function lookupFor(
  { pattern, size }: PatternStart,
  known: KnownTerms,
): Lookup | null {
  let best: Lookup | null = null;
  for (const position of ["subject", "object"] as const) {
    const term = position === "subject" ? pattern.subject : pattern.object;
    const terms = isQueryVar(term) ? known.of(getQueryVarName(term)) : null;
    // A store does not have to find a quad by a triple term.
    if (terms === null || terms.some(({ termType }) => termType === "Quad")) {
      continue;
    }
    // No triple has a literal as its subject.
    const possible =
      position === "subject"
        ? terms.filter(({ termType }) => termType !== "Literal")
        : terms;
    const lookup: Lookup = { position, terms: possible };
    if (
      possible.length <= mostTerms(size) &&
      (best === null || lookupCost(lookup) < lookupCost(best))
    ) {
      best = lookup;
    }
  }
  return best;
}

/**
 * lookUpPattern reads the quads of a pattern that have one of the terms, or
 * returns null if the store prefers to have the whole pattern read.
 */
export async function lookUpPattern(
  store: RdfSource<RdfQuad>,
  { pattern }: PatternStart,
  { position, terms }: Lookup,
  limits?: ExecutionLimits,
): Promise<ScanEntry | null> {
  const predicate = simplePredicate(pattern.predicate);
  const { subject, object } = pattern;
  const entry = { subject, predicate, object };
  if (terms.length === 0) {
    return { ...entry, candidates: [] };
  }
  const dataset = datasetStoreOf(store);
  const fixedSubject = patternConstant(subject);
  const fixedPredicate = patternConstant(predicate);
  const fixedObject = patternConstant(object);
  if (storeKindOf(dataset) === "memory") {
    const candidates: RdfQuad[] = [];
    for (const term of terms) {
      const found = await matchQuads(
        store,
        position === "subject" ? term : fixedSubject,
        fixedPredicate,
        position === "object" ? term : fixedObject,
        null,
        limits,
      );
      for (const quad of found) {
        candidates.push(quad);
      }
    }
    return { ...entry, candidates };
  }
  const graph = resolveGraphScope(store);
  const found = await drainStream(
    () =>
      matchAnyViaStore(
        dataset,
        position === "subject" ? terms : listOf(fixedSubject),
        fixedPredicate,
        position === "object" ? terms : listOf(fixedObject),
        graph,
      ),
    limits,
  );
  if (found === null) {
    return null;
  }
  // The store may add quads, and nothing after this checks the constants.
  const candidates = found.filter(
    (quad) =>
      isOrAny(fixedSubject, quad.subject) &&
      isOrAny(fixedPredicate, quad.predicate) &&
      isOrAny(fixedObject, quad.object) &&
      isOrAny(graph, quad.graph),
  );
  return { ...entry, candidates };
}

function isOrAny(wanted: RdfTerm | null, term: RdfTerm): boolean {
  return wanted === null || sameRdfTerm(wanted, term);
}

/** listOf puts a constant in a list, and leaves null, for any term, as it is. */
function listOf(term: RdfTerm | null): RdfTerm[] | null {
  return term === null ? null : [term];
}
