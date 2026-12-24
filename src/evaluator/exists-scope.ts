import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { ExistsScan } from "@/evaluator/exists-scan.ts";
import type { TermBinding } from "@/evaluator/join-bindings.ts";
import type { RdfQuad, RdfQuadGraph, RdfTerm } from "@/parser/rdf-terms.ts";
import { RDF_REIFIES } from "@/evaluator/reified.ts";
import type { QuadIndex } from "@/quad-store.ts";
import { sameRdfTerm, termKey } from "@/term/mod.ts";

/**
 * ExistsSnapshot is the indexed quads that the EXISTS probes of a group read.
 * Each group resolves its own snapshot once (see ExistsReads) and threads it
 * explicitly through the EXISTS hooks — never re-reading the shared cache
 * mid-evaluation — so concurrent execute() calls on one engine cannot swap the
 * snapshot out from under each other (issue #72).
 */
export interface ExistsSnapshot {
  quads: RdfQuad[];
  index: QuadIndex;
  /**
   * complete tells that it holds the whole dataset. Otherwise it holds what the
   * group's EXISTS patterns can match, and only those may be probed with it.
   */
  complete: boolean;
  /** scans says what it read: it holds every quad that one of them matches. */
  scans: ExistsScan[];
}

/**
 * ExistsScope is what one EXISTS probe reads: the snapshot, the quads of the
 * graph it is scoped to, and the request's base and limits.
 */
export interface ExistsScope {
  candidates: RdfQuad[];
  graph: RdfTerm;
  index: QuadIndex;
  quads: RdfQuad[];
  baseIri: string | undefined;
  limits: ExecutionLimits | undefined;
  /** solution is the outer solution, which every group of the probe starts from. */
  solution: TermBinding;
  /** replaced holds the outer terms of variables that the group sets itself. */
  replaced: TermBinding;
}

/**
 * existsScope scopes a snapshot to one graph, which reads every quad once.
 * Nested probes over the same graph reuse the result.
 */
export function existsScope(
  snapshot: { quads: RdfQuad[]; index: QuadIndex },
  graph: RdfTerm,
  baseIri: string | undefined,
  limits: ExecutionLimits | undefined,
): ExistsScope {
  const { quads, index } = snapshot;
  limits?.countWork(quads.length);
  const candidates = quads.filter((item) => sameRdfTerm(item.graph, graph));
  limits?.countBytes(8 * candidates.length);
  return {
    candidates,
    graph,
    index,
    quads,
    baseIri,
    limits,
    solution: {},
    replaced: {},
  };
}

/**
 * existsCandidates returns the quads of a scope that a triple pattern can match:
 * the `rdf:reifies` statements, those with a triple term, or all of them.
 */
export function existsCandidates(
  scope: ExistsScope,
  reifies: boolean,
  tripleTermObject: boolean,
): RdfQuad[] {
  const { candidates, limits } = scope;
  limits?.countPattern();
  if (!reifies && !tripleTermObject) {
    return candidates;
  }
  limits?.countWork(candidates.length);
  return reifies
    ? candidates.filter(
        (item) =>
          item.predicate.termType === "NamedNode" &&
          item.predicate.value === RDF_REIFIES,
      )
    : candidates.filter((item) => item.object.termType === "Quad");
}

/**
 * namedGraphTerms returns every named graph term present in the drained quad
 * snapshot (the synchronous twin of namedGraphs, for the EXISTS evaluator).
 */
export function namedGraphTerms(quads: RdfQuad[]): RdfQuadGraph[] {
  const seen = new Map<string, RdfQuadGraph>();
  const out: RdfQuadGraph[] = [];
  for (let index = 0; index < quads.length; index++) {
    const item = quads[index];
    if (item.graph.termType !== "DefaultGraph") {
      const key = termKey(item.graph);
      if (!seen.has(key)) {
        seen.set(key, item.graph);
        out.push(item.graph);
      }
    }
  }
  return out;
}
