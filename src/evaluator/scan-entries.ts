import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { RdfQuad, RdfSource } from "@/parser/rdf-terms.ts";
import type { Term as SparqlTerm, Triple } from "@/parser/sparql-parser.ts";
import type { ScanEntry } from "@/evaluator/join-bindings.ts";
import { isReifiesPattern } from "@/evaluator/reified.ts";
import { isQueryVar, scanEntry } from "@/evaluator/scan-entry.ts";
import { simplePredicate } from "@/quad-store.ts";
import { sparqlTermToRdfTerm, termKey } from "@/term/mod.ts";

/**
 * scanEntries scans every pattern of a block. Patterns with the same constants
 * have the same candidates, so they share one scan and one array.
 */
export function scanEntries(
  store: RdfSource<RdfQuad>,
  patterns: Triple[],
  limits?: ExecutionLimits,
): Promise<ScanEntry[]> {
  const scans = new Map<string, Promise<ScanEntry>>();
  return Promise.all(
    patterns.map((pattern) => {
      const predicate = simplePredicate(pattern.predicate);
      const key = scanKey(pattern.subject, predicate, pattern.object);
      let scan = scans.get(key);
      if (scan === undefined) {
        scan = scanEntry(store, pattern, limits);
        scans.set(key, scan);
      }
      return scan.then((entry): ScanEntry => ({
        subject: pattern.subject,
        predicate,
        object: pattern.object,
        candidates: entry.candidates,
        reifies: entry.reifies,
        tripleTermObject: entry.tripleTermObject,
      }));
    }),
  );
}

/** scanKey names the scan a pattern needs; any variable reads the same. */
export function scanKey(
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
