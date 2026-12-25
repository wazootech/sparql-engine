import type { RdfQuad, RdfSource } from "@/parser/rdf-terms.ts";
import type { Triple } from "@/parser/sparql-parser.ts";
import { GraphScopedStore, type QuadIndex } from "@/quad-store.ts";
import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { ExistsSnapshot } from "@/evaluator/exists-scope.ts";
import {
  type KnownSubjects,
  subjectsToRead,
} from "@/evaluator/known-subjects.ts";
import {
  isPropertyPath,
  joinPathPattern,
  joinTriplePattern,
  scanEntry,
  scanPathEntry,
} from "@/evaluator/join.ts";
import type { TermBinding } from "@/evaluator/join.ts";
import type { PatternStatistics } from "@/planner/pattern-statistics.ts";
import { PlanGroup } from "@/planner/query-plan.ts";
import { storeKindOf } from "@/store-kind.ts";
import { expandReifiedTriples } from "@/evaluator/reified.ts";
import type { BgpState } from "@/evaluator/evaluate-group.ts";
import { evaluateWithReordering } from "@/evaluator/evaluate-with-reordering.ts";

/**
 * existsIndexForScope returns the prepared snapshot index for reuse by the
 * main BGP join path, or null when reuse would be unsafe. The snapshot
 * spans every graph, but the main path scans through a graph-scoped store
 * view, so the two universes coincide only when the current scope is the
 * default graph and the store holds no named-graph quads (then every
 * scanned quad is in the snapshot). In every other case — a named scope,
 * or named graphs in the store — probing the all-graph index could return
 * quads outside the scope, so the per-join build over the scoped candidates
 * stays. It also stays for a snapshot that is not complete: that one holds
 * only what EXISTS needs, so a join over it would lose solutions.
 */
function existsIndexForScope(
  store: RdfSource<RdfQuad>,
  snapshot: ExistsSnapshot | null,
): QuadIndex | null {
  if (snapshot === null || !snapshot.complete) {
    return null;
  }
  if (
    storeKindOf(store) === "graph-scoped" &&
    (store as GraphScopedStore).graphTermType !== "DefaultGraph"
  ) {
    return null;
  }
  if (snapshot.quads.some((item) => item.graph.termType !== "DefaultGraph")) {
    return null;
  }
  return snapshot.index;
}

/**
 * joinBgp joins the current solutions against the triples of one BGP
 * block, optionally reordering the triples by estimated join cost. The
 * written-order path returns the pattern chain as a lazy generator (issue
 * #74): each triple's join yields extended bindings one at a time, so the
 * intermediate per-pattern binding arrays are never held. The reordered
 * path keeps eager per-join materialization because the cost estimate
 * needs the current result set.
 */
export async function joinBgp(
  state: BgpState,
  triples: Triple[],
  bindings: TermBinding[],
  store: RdfSource<RdfQuad>,
  snapshot: ExistsSnapshot | null,
  stats: PatternStatistics,
  limits?: ExecutionLimits,
  known: KnownSubjects | null = null,
): Promise<TermBinding[]> {
  // Reified-triple patterns (`<< s p o >>`, annotation `{| ... |}`) expand
  // into plain `rdf:reifies` triples before any scanning or reordering.
  const expanded = expandReifiedTriples(triples);
  const hasPath = expanded.some((triple) => isPropertyPath(triple.predicate));
  // When the EXISTS snapshot is prepared and its universe coincides with
  // this scope (see existsIndexForScope), join against the prebuilt index
  // instead of rebuilding one over each pattern's candidate bucket — the
  // snapshot is already indexed once per query, so the per-join build is
  // pure waste.
  const prebuiltIndex = existsIndexForScope(store, snapshot);
  if (state.reorderPatterns && expanded.length > 1 && !hasPath) {
    return await evaluateWithReordering(
      state,
      expanded,
      bindings,
      store,
      prebuiltIndex,
      stats,
      limits,
      known,
    );
  }
  const group = limits?.plan ? new PlanGroup(limits.plan, bindings) : undefined;
  // A single-pattern BGP has no chain to stream, so it takes the eager
  // array join (which is also measurably lighter than the generator for
  // the unselective full-scan case). Only a multi-pattern BGP composes
  // the lazy join chain, which streams the intermediate binding flow
  // instead of materializing an array per pattern.
  if (expanded.length === 1) {
    const triple = expanded[0];
    const input = bindings;
    if (isPropertyPath(triple.predicate)) {
      const entry = await scanPathEntry(
        store,
        triple.predicate,
        triple.subject,
        triple.object,
        limits,
      );
      group?.path(triple, entry.pairs.length);
      if (limits?.planOnly) return [];
      const joined = joinPathPattern(input, entry, limits);
      group?.joined(joined.length);
      return joined;
    }
    const subjects = await subjectsToRead(state, triple, known, limits);
    const entry = await scanEntry(store, triple, limits, subjects);
    group?.scan(entry);
    if (limits?.planOnly) return [];
    const joined = joinTriplePattern(input, entry, prebuiltIndex, null, limits);
    group?.joined(joined.length);
    return joined;
  }
  let result: TermBinding[] = bindings;
  for (const triple of expanded) {
    // Per-join cancellation checkpoint (issue #122): each BGP join is a
    // boundary, so an aborted request stops the chain at the next triple.
    limits?.check();
    if (isPropertyPath(triple.predicate)) {
      const entry = await scanPathEntry(
        store,
        triple.predicate,
        triple.subject,
        triple.object,
        limits,
      );
      group?.path(triple, entry.pairs.length);
      if (limits?.planOnly) continue;
      result = joinPathPattern(
        result,
        entry,
        limits,
      ) as unknown as TermBinding[];
    } else {
      const subjects = await subjectsToRead(state, triple, known, limits);
      const entry = await scanEntry(store, triple, limits, subjects);
      group?.scan(entry);
      if (limits?.planOnly) continue;
      result = joinTriplePattern(result, entry, prebuiltIndex, null, limits);
    }
    group?.joined(result.length);
  }
  return result;
}
