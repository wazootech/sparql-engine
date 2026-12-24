import type { Pattern } from "@/parser/sparql-parser.ts";
import { simplePredicate } from "@/quad-store.ts";
import {
  existsCandidates,
  type ExistsScope,
} from "@/evaluator/exists-scope.ts";
import {
  isPropertyPath,
  joinPathPattern,
  joinTriplePattern,
  scanPathEntrySync,
} from "@/evaluator/join.ts";
import type { ScanEntry, TermBinding } from "@/evaluator/join.ts";
import { withOuterTerms } from "@/evaluator/exists-outer.ts";
import { expandReifiedTriples, isReifiesPattern } from "@/evaluator/reified.ts";

/** existsTriples joins triples and property paths over the scoped snapshot. */
export function existsTriples(
  pattern: Extract<Pattern, { type: "bgp" }>,
  bindings: TermBinding[],
  scope: ExistsScope,
): TermBinding[] {
  const { candidates, graph, index, limits } = scope;
  let result = withOuterTerms(pattern, bindings, scope);
  for (const triple of expandReifiedTriples(pattern.triples)) {
    if (isPropertyPath(triple.predicate)) {
      // Property paths inside EXISTS evaluate synchronously over the
      // graph-scoped candidate set, mirroring the main-pattern
      // scanPathEntry semantics (pair dedup unless multiset, constant
      // endpoint pruning, reflexive closures over the scope's nodes).
      const entry = scanPathEntrySync(
        candidates,
        triple.predicate,
        triple.subject,
        triple.object,
        limits,
      );
      result = joinPathPattern(result, entry, limits);
      continue;
    }
    const predicate = simplePredicate(triple.predicate);
    const reifies = isReifiesPattern(predicate, triple.object);
    const tripleTermObject = !reifies && triple.object.termType === "Quad";
    const entry: ScanEntry = {
      subject: triple.subject,
      predicate,
      object: triple.object,
      reifies,
      tripleTermObject,
      // probeQuadIndex checks only s/p/o, so the graph scope is
      // enforced on the probed matches via the join's graphScope (the
      // prebuilt snapshot index spans every graph). Reifies patterns
      // scan every `rdf:reifies` statement in the scope, and
      // triple-term objects scan every quad with a triple-term object
      // (both subsets of the scoped candidates).
      candidates: existsCandidates(scope, reifies, tripleTermObject),
    };
    // The join probes the once-per-query snapshot index with each
    // solution's resolved positions (constants and bound variables)
    // instead of rebuilding an index over the probed bucket per
    // solution — the EXISTS hook joins one solution at a time. The
    // index is the call's captured snapshot, never re-read from the
    // shared cache mid-evaluation (issue #72). The group materializes
    // the generator at the pattern boundary, so the sync path stays
    // eager.
    result = joinTriplePattern(result, entry, index, graph, limits);
  }
  return result;
}
