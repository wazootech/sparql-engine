import type { KnownTerms } from "@/evaluator/known-terms.ts";
import type { Position } from "@/evaluator/match-terms.ts";
import type { PatternStart } from "@/evaluator/pattern-start.ts";
import { getQueryVarName, isQueryVar } from "@/evaluator/scan-entry.ts";
import type { RdfTerm } from "@/parser/rdf-terms.ts";

/**
 * LOOKUP_QUADS is how many quads a MemoryStore reads in the time that it takes to
 * find those of one term. This only decides what is faster: a wrong value can not
 * make a join read much more, as nextMemoryRead() limits that.
 */
const LOOKUP_QUADS = 10;

/** Lookup is the known terms of one position of a pattern. */
export interface Lookup {
  readonly position: Position;
  readonly terms: RdfTerm[];
}

/** NextRead is a pattern to read, with the terms to look up, or null to scan. */
export interface NextRead {
  readonly index: number;
  readonly lookup: Lookup | null;
  /** most is how many quads to read of the pattern if nothing is looked up. */
  readonly most: number;
}

/**
 * lookupsFor lists the positions of a pattern whose terms are known, unless one of
 * them is a triple term, which a store does not have to find.
 */
export function lookupsFor(
  { pattern }: PatternStart,
  known: KnownTerms,
): Lookup[] {
  const lookups: Lookup[] = [];
  for (const position of ["subject", "object"] as const) {
    const term = position === "subject" ? pattern.subject : pattern.object;
    const terms = isQueryVar(term) ? known.of(getQueryVarName(term)) : null;
    if (terms === null || terms.some(({ termType }) => termType === "Quad")) {
      continue;
    }
    // No triple has a literal as its subject.
    const possible =
      position === "subject"
        ? terms.filter(({ termType }) => termType !== "Literal")
        : terms;
    lookups.push({ position, terms: possible });
  }
  return lookups;
}

/**
 * nextMemoryRead picks what to read next from a MemoryStore, which knows how many
 * quads each read takes: the cheapest lookup, or if there is none that costs less
 * than its whole pattern, the shortest pattern. PatternSource never repeats a term,
 * so all reads of a pattern are three times its quads at most.
 */
export function nextMemoryRead(
  block: PatternStart[],
  known: KnownTerms,
): NextRead {
  let best: NextRead = { index: -1, lookup: null, most: Infinity };
  let bestCost = Infinity;
  let shortest = Infinity;
  for (let index = 0; index < block.length; index++) {
    const start = block[index];
    if (start.entry !== null) {
      continue;
    }
    const size = start.source.size ?? 0;
    for (const lookup of lookupsFor(start, known)) {
      const cost = lookupWork(start, lookup, Math.min(size, bestCost));
      if (cost <= size && cost < bestCost) {
        best = { index, lookup, most: Infinity };
        bestCost = cost;
      }
    }
    if (bestCost === Infinity && size < shortest) {
      best = { index, lookup: null, most: Infinity };
      shortest = size;
    }
  }
  return best;
}

/** lookupWork is the work of a lookup, or Infinity if it is more than `most`. */
function lookupWork(
  { source }: PatternStart,
  { position, terms }: Lookup,
  most: number,
): number {
  if (terms.length === 0) {
    return 0;
  }
  let work = 0;
  for (const term of source.missing(position, terms)) {
    work += LOOKUP_QUADS + (source.sizeOf(position, term) ?? 0);
    if (work > most) {
      return Infinity;
    }
  }
  return work;
}
