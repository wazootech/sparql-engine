import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { ScanEntry } from "@/evaluator/join-bindings.ts";
import { isReifiesPattern } from "@/evaluator/reified.ts";
import { scanKey } from "@/evaluator/scan-entries.ts";
import { patternConstant, scanEntry } from "@/evaluator/scan-entry.ts";
import type { RdfQuad, RdfSource } from "@/parser/rdf-terms.ts";
import type { Triple } from "@/parser/sparql-parser.ts";
import {
  datasetStoreOf,
  matchQuads,
  resolveGraphScope,
  simplePredicate,
} from "@/quad-store.ts";
import { asMemoryStore, storeKindOf } from "@/store-kind.ts";
import { hasMatchAny } from "@/store/match-any.ts";

/**
 * LONG_PATTERN is how many quads a pattern matches before a join looks up the
 * ones it needs. It is one page of a database read in the Worlds stores, so a
 * join of shorter patterns reads what it read without lookups.
 */
export const LONG_PATTERN = 1000;

/** PatternStart is a pattern that was read up to LONG_PATTERN. */
export interface PatternStart {
  readonly pattern: Triple;
  /** key is the same for patterns that read the same quads. */
  readonly key: string;
  /** entry is the whole scan of the pattern, or null if the pattern is long. */
  readonly entry: ScanEntry | null;
  /** size is how many quads a long pattern's scan reads, or null if unknown. */
  readonly size: number | null;
}

/** canLookUp tells whether the store finds the quads of given terms cheaply. */
export function canLookUp(store: RdfSource<RdfQuad>): boolean {
  const dataset = datasetStoreOf(store);
  return storeKindOf(dataset) === "memory" || hasMatchAny(dataset);
}

/**
 * startPatterns reads the start of every pattern of a block at the same time.
 * Patterns with the same constants share one read, as in scanEntries.
 */
export function startPatterns(
  store: RdfSource<RdfQuad>,
  patterns: Triple[],
  long: number,
  limits?: ExecutionLimits,
): Promise<PatternStart[]> {
  const starts = new Map<string, Promise<StartRead>>();
  return Promise.all(
    patterns.map(async (pattern): Promise<PatternStart> => {
      const { subject, object } = pattern;
      const predicate = simplePredicate(pattern.predicate);
      const key = scanKey(subject, predicate, object);
      let started = starts.get(key);
      if (started === undefined) {
        started = startPattern(store, pattern, long, limits);
        starts.set(key, started);
      }
      const { entry, size } = await started;
      const own = entry && { ...entry, subject, predicate, object };
      return { pattern, key, entry: own, size };
    }),
  );
}

/** StartRead is what the read of a start found, for all patterns that share it. */
type StartRead = Pick<PatternStart, "entry" | "size">;

async function startPattern(
  store: RdfSource<RdfQuad>,
  pattern: Triple,
  long: number,
  limits?: ExecutionLimits,
): Promise<StartRead> {
  const { subject, object } = pattern;
  const predicate = simplePredicate(pattern.predicate);
  const dataset = datasetStoreOf(store);
  const whole = async (): Promise<StartRead> => ({
    entry: await scanEntry(store, pattern, limits),
    size: null,
  });
  // These match on the parts of a triple term, which no store looks up.
  if (isReifiesPattern(predicate, object) || object.termType === "Quad") {
    return await whole();
  }
  const fixedSubject = patternConstant(subject);
  const fixedPredicate = patternConstant(predicate);
  const fixedObject = patternConstant(object);
  const graph = resolveGraphScope(store);
  if (storeKindOf(dataset) === "memory") {
    const memory = asMemoryStore(dataset);
    const size = memory.scanSize(
      fixedSubject,
      fixedPredicate,
      fixedObject,
      graph,
    );
    return size < long ? await whole() : { entry: null, size };
  }
  const candidates = await matchQuads(
    store,
    fixedSubject,
    fixedPredicate,
    fixedObject,
    null,
    limits,
    long,
  );
  const entry =
    candidates.length < long
      ? { subject, predicate, object, candidates }
      : null;
  return { entry, size: null };
}
