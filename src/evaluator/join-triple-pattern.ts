import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { RdfTerm } from "@/parser/rdf-terms.ts";
import { buildQuadIndex, probeQuadIndex } from "@/quad-store.ts";
import type { QuadIndex } from "@/quad-store.ts";
import {
  extendedBinding,
  patternVariables,
} from "@/evaluator/extended-binding.ts";
import type { ScanEntry, TermBinding } from "@/evaluator/join-bindings.ts";
import {
  getQueryVarName,
  isQueryVar,
  resolveTerm,
} from "@/evaluator/scan-entry.ts";
import {
  joinReifiesPattern,
  joinTripleTermObject,
} from "@/evaluator/join-reified.ts";
import { sameRdfTerm } from "@/term/mod.ts";

/**
 * joinTriplePattern joins the current bindings against a triple pattern with
 * a hash join: candidate quads come from the pattern's single indexed store
 * scan (performed once by the caller), and bindings probe a positional index
 * instead of issuing a stream round trip per binding. This array form is the
 * eager path: a single-pattern BGP (where there is no chain to stream), the
 * reordered BGP path (whose cost estimate needs the materialized result
 * set), and the synchronous EXISTS hooks. The lazy BGP chain uses
 * joinTriplePatternLazy instead.
 *
 * prebuiltIndex supplies an already-built QuadIndex (the EXISTS hooks' drained
 * snapshot index) so the join probes it directly instead of rebuilding an
 * index over the candidates on every call — the EXISTS hooks join one
 * solution at a time, so a fresh build there would re-index the candidates
 * per probe, and the main path reuses the snapshot when its universe
 * coincides with the current scope (see BgpEvaluator.existsIndexForScope).
 * graphScope filters the probed quads to one graph: the prebuilt snapshot
 * index spans every graph, so matches must be scoped before binding extension
 * (the main path's candidates are already graph-scoped via GraphScopedStore).
 */
export function joinTriplePattern(
  currentBindings: TermBinding[],
  entry: ScanEntry,
  prebuiltIndex?: QuadIndex | null,
  graphScope?: RdfTerm | null,
  limits?: ExecutionLimits,
): TermBinding[] {
  if (entry.reifies) {
    return joinReifiesPattern(currentBindings, entry, limits);
  }
  if (entry.tripleTermObject) {
    return joinTripleTermObject(currentBindings, entry, limits);
  }
  const subject = entry.subject;
  const predicate = entry.predicate;
  const object = entry.object;

  const subjectIsVariable = isQueryVar(subject);
  const predicateIsVariable = isQueryVar(predicate);
  const objectIsVariable = isQueryVar(object);

  const variables = patternVariables(subject, predicate, object);
  const candidateQuads = entry.candidates;

  const needsIndex =
    prebuiltIndex != null
      ? false
      : currentBindings.some(
          (binding) =>
            (subjectIsVariable &&
              binding[getQueryVarName(subject)] !== undefined) ||
            (predicateIsVariable &&
              binding[getQueryVarName(predicate)] !== undefined) ||
            (objectIsVariable &&
              binding[getQueryVarName(object)] !== undefined),
        );
  const quadIndex =
    prebuiltIndex != null
      ? prebuiltIndex
      : needsIndex
        ? buildQuadIndex(candidateQuads)
        : null;

  // The candidates match the constants already; only a larger index needs them.
  const own = quadIndex?.quads === candidateQuads;
  const probeSubject = subjectIsVariable || !own;
  const probePredicate = predicateIsVariable || !own;
  const probeObject = objectIsVariable || !own;

  const nextBindings: TermBinding[] = [];

  for (
    let bindingIndex = 0;
    bindingIndex < currentBindings.length;
    bindingIndex++
  ) {
    const binding = currentBindings[bindingIndex];
    const resolvedSubject = probeSubject ? resolveTerm(subject, binding) : null;
    const resolvedPredicate = probePredicate
      ? resolveTerm(predicate, binding)
      : null;
    const resolvedObject = probeObject ? resolveTerm(object, binding) : null;

    const matchingQuads =
      quadIndex === null
        ? candidateQuads
        : probeQuadIndex(
            quadIndex,
            candidateQuads,
            resolvedSubject,
            resolvedPredicate,
            resolvedObject,
            limits,
          );
    limits?.countWork(matchingQuads.length + 1);
    const scopedQuads =
      graphScope === undefined || graphScope === null
        ? matchingQuads
        : matchingQuads.filter((item) => sameRdfTerm(item.graph, graphScope));

    for (let quadIndex2 = 0; quadIndex2 < scopedQuads.length; quadIndex2++) {
      const matchQuad = scopedQuads[quadIndex2];
      const extended = extendedBinding(binding, variables, matchQuad);
      if (extended !== null) {
        limits?.countRow(extended);
        nextBindings.push(extended);
      }
    }
  }

  return nextBindings;
}
