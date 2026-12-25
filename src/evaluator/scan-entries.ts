import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { RdfQuad, RdfSource, RdfTerm } from "@/parser/rdf-terms.ts";
import type { Term as SparqlTerm, Triple } from "@/parser/sparql-parser.ts";
import type { ScanEntry } from "@/evaluator/join-bindings.ts";
import { isReifiesPattern } from "@/evaluator/reified.ts";
import { isQueryVar, scanEntry } from "@/evaluator/scan-entry.ts";
import { simplePredicate } from "@/quad-store.ts";
import { sparqlTermToRdfTerm, termKey } from "@/term/mod.ts";

/**
 * scanEntries scans every pattern of a block. Patterns with the same constants
 * have the same candidates, so they share one scan and one array. `subjects` gives
 * the subjects to read each pattern for, or null for any; a shared scan reads
 * those of every pattern that shares it.
 */
export function scanEntries(
  store: RdfSource<RdfQuad>,
  patterns: Triple[],
  limits?: ExecutionLimits,
  subjects: (RdfTerm[] | null)[] = [],
): Promise<ScanEntry[]> {
  const keys = patterns.map((pattern) =>
    scanKey(
      pattern.subject,
      simplePredicate(pattern.predicate),
      pattern.object,
    ),
  );
  const scans = new Map<string, Promise<ScanEntry>>();
  return Promise.all(
    patterns.map((pattern, index) => {
      const key = keys[index];
      let scan = scans.get(key);
      if (scan === undefined) {
        const only = sharedSubjects(
          subjects.filter((_, other) => keys[other] === key),
        );
        scan = scanEntry(store, pattern, limits, only);
        scans.set(key, scan);
      }
      return scan.then((entry): ScanEntry => ({
        subject: pattern.subject,
        predicate: simplePredicate(pattern.predicate),
        object: pattern.object,
        candidates: entry.candidates,
        reifies: entry.reifies,
        tripleTermObject: entry.tripleTermObject,
        narrowed: entry.narrowed,
      }));
    }),
  );
}

/** sharedSubjects joins lists of subjects, or returns null if one is for any. */
function sharedSubjects(lists: (RdfTerm[] | null)[]): RdfTerm[] | null {
  if (lists.length === 0) {
    return null;
  }
  const shared = new Map<string, RdfTerm>();
  for (const list of lists) {
    if (list === null) {
      return null;
    }
    for (const term of list) {
      shared.set(termKey(term), term);
    }
  }
  return [...shared.values()];
}

/** scanKey names the scan a pattern needs; any variable reads the same. */
function scanKey(
  subject: SparqlTerm,
  predicate: SparqlTerm,
  object: SparqlTerm,
): string {
  const part = (term: SparqlTerm): string =>
    isQueryVar(term) ? "" : termKey(sparqlTermToRdfTerm(term));
  if (isReifiesPattern(predicate, object)) {
    return "reifies";
  }
  return JSON.stringify([
    part(subject),
    part(predicate),
    object.termType === "Quad" ? "triple term" : part(object),
  ]);
}
