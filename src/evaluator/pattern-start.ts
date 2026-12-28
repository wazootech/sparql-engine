import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { ScanEntry } from "@/evaluator/join-bindings.ts";
import { PatternSource } from "@/evaluator/pattern-source.ts";
import { isReifiesPattern } from "@/evaluator/reified.ts";
import { scanKey } from "@/evaluator/scan-entries.ts";
import { scanEntry } from "@/evaluator/scan-entry.ts";
import type { RdfQuad, RdfSource } from "@/parser/rdf-terms.ts";
import type { Triple } from "@/parser/sparql-parser.ts";
import { datasetStoreOf, simplePredicate } from "@/quad-store.ts";
import { storeKindOf } from "@/store-kind.ts";
import { hasMatchAny } from "@/store/match-any.ts";

/**
 * LONG_PATTERN is how many quads a pattern matches before a join looks up the
 * ones it needs. It is one page of a database read in the Worlds stores, so a
 * join of shorter patterns reads what it read without lookups.
 */
export const LONG_PATTERN = 1000;

/** PatternStart is a pattern of a block, and what is known of its quads. */
export interface PatternStart {
  readonly pattern: Triple;
  /** source reads the quads, and is the same for patterns with the same constants. */
  readonly source: PatternSource;
  /** entry has all quads that the join needs, or null if they are not read yet. */
  readonly entry: ScanEntry | null;
}

/** canLookUp tells whether the store finds the quads of given terms cheaply. */
export function canLookUp(store: RdfSource<RdfQuad>): boolean {
  const dataset = datasetStoreOf(store);
  return storeKindOf(dataset) === "memory" || hasMatchAny(dataset);
}

/** openPatterns prepares the patterns of a block, and reads nothing yet. */
export function openPatterns(
  store: RdfSource<RdfQuad>,
  patterns: Triple[],
  page: number,
  limits?: ExecutionLimits,
): PatternStart[] {
  const sources = new Map<string, PatternSource>();
  return patterns.map((pattern): PatternStart => {
    const predicate = simplePredicate(pattern.predicate);
    const key = scanKey(pattern.subject, predicate, pattern.object);
    const source =
      sources.get(key) ?? new PatternSource(store, pattern, page, limits);
    sources.set(key, source);
    return { pattern, source, entry: null };
  });
}

/** startPatterns reads the start of every pattern at the same time. */
export async function startPatterns(
  store: RdfSource<RdfQuad>,
  block: PatternStart[],
  long: number,
  limits?: ExecutionLimits,
): Promise<PatternStart[]> {
  // Patterns with the same constants share a source, and so one read.
  const firsts = block.filter(
    ({ source }, index) =>
      block.findIndex((other) => other.source === source) === index,
  );
  const reads = await Promise.all(
    firsts.map(({ pattern, source }) =>
      startPattern(store, pattern, source, long, limits),
    ),
  );
  return block.map(({ pattern, source }): PatternStart => {
    const read = reads[firsts.findIndex((first) => first.source === source)];
    const entry = read === null ? null : entryOf(pattern, read);
    return { pattern, source, entry };
  });
}

async function startPattern(
  store: RdfSource<RdfQuad>,
  pattern: Triple,
  source: PatternSource,
  long: number,
  limits?: ExecutionLimits,
): Promise<ScanEntry | null> {
  const { subject, object } = pattern;
  const predicate = simplePredicate(pattern.predicate);
  // These match on the parts of a triple term, which no store looks up.
  if (isReifiesPattern(predicate, object) || object.termType === "Quad") {
    return await scanEntry(store, pattern, limits);
  }
  if (source.size === null || source.size < long) {
    await source.readPage();
  }
  const candidates = source.whole;
  return candidates === null || candidates.length >= long
    ? null
    : { subject, predicate, object, candidates };
}

/** entryOf gives a pattern the quads that were read for it or for one like it. */
export function entryOf(
  pattern: Triple,
  read: Pick<ScanEntry, "candidates" | "reifies" | "tripleTermObject">,
): ScanEntry {
  const { subject, object } = pattern;
  const predicate = simplePredicate(pattern.predicate);
  const { candidates, reifies, tripleTermObject } = read;
  return {
    subject,
    predicate,
    object,
    candidates,
    reifies,
    tripleTermObject,
  };
}
