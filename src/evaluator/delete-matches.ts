import type { RdfQuad, RdfTerm } from "@/parser/rdf-terms.ts";
import type {
  Pattern,
  Term as SparqlTerm,
  Triple,
} from "@/parser/sparql-parser.ts";
import type { TermBinding } from "@/evaluator/bgp-evaluator.ts";
import { CountedKeys } from "@/evaluator/counted-keys.ts";
import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import {
  buildQuadIndex,
  matchQuads,
  probeQuadIndex,
  simplePredicate,
} from "@/quad-store.ts";
import { quadDedupKey } from "@/term/quad-narrow.ts";
import { sameRdfTerm } from "@/term/mod.ts";
import { triplesWork, templateTriples } from "@/evaluator/update-template.ts";
import { expandDeleteTriples } from "@/evaluator/expand-delete-triples.ts";
import { DataFactory } from "@/term/data-factory.ts";
import type { UpdateState } from "@/evaluator/apply-operation.ts";
import { convertTerm } from "@/evaluator/pattern-quads.ts";
import { resolveDeleteTerm } from "@/evaluator/resolve-delete-term.ts";

const { defaultGraph } = DataFactory;

/**
 * deleteMatches removes every quad matching the instantiated delete
 * templates across all solutions. The template's constants and wildcard
 * blank nodes are fixed for every solution, so each triple is scanned from
 * the store exactly once; the resulting candidates are indexed positionally
 * and probed in memory per solution. Unbound variables skip the triple;
 * blank nodes act as wildcards. The optional check sees each match with its
 * solution, and may throw.
 *
 * Prior art: running one store scan per template and probing its indexed
 * candidates for every solution — instead of re-scanning per solution —
 * shares one access path across many evaluations, the multiple-query
 * optimization idea of Sellis.
 * @see {@link https://doi.org/10.1145/42201.42203 Sellis, "Multiple-Query Optimization," ACM TODS 13(1), 1988, pp. 23â€“52}
 */
export async function deleteMatches(
  state: UpdateState,
  pattern: Pattern,
  bindings: TermBinding[],
  remove: (item: RdfQuad) => unknown,
  withGraph: RdfTerm | null = null,
  limits?: ExecutionLimits,
  check?: (item: RdfQuad, binding: TermBinding) => void,
): Promise<void> {
  if (bindings.length === 0) {
    return;
  }
  const graphName = pattern.type === "graph" ? pattern.name : null;
  // A variable graph name resolves per solution (`GRAPH ?g { ... }`); a
  // constant graph (or a non-GRAPH template) fixes the graph for every
  // solution and keeps the single store scan.
  const variableGraph = graphName?.termType === "Variable";
  const fixedGraph = !variableGraph
    ? graphName
      ? convertTerm(graphName, null)
      : (withGraph ?? defaultGraph())
    : null;
  for (const triple of expandDeleteTriples(templateTriples(pattern))) {
    const work = triplesWork([triple]);
    const scan = deleteScanPositions(triple);
    // A variable graph scans every graph and filters per solution below.
    const candidates = await matchQuads(
      state.source,
      scan.s,
      scan.p,
      scan.o,
      variableGraph ? null : fixedGraph,
      limits,
    );
    const index = buildQuadIndex(candidates);
    // Quads are removed at most once across all solutions: a second
    // removeQuad for the same quad is a store no-op that still costs an
    // index scan, and buffering duplicate deletes wastes transaction space.
    const removed = new CountedKeys(limits);
    for (const binding of bindings) {
      limits?.countWork(work);
      let graph: RdfTerm | null = fixedGraph;
      if (variableGraph) {
        const bound = binding[graphName!.value];
        if (!bound) {
          continue;
        }
        graph = bound;
      }
      const subject = resolveDeleteTerm(triple.subject, binding);
      const predicate = resolveDeleteTerm(
        simplePredicate(triple.predicate),
        binding,
      );
      const object = resolveDeleteTerm(triple.object, binding);
      if (
        subject.kind === "skip" ||
        predicate.kind === "skip" ||
        object.kind === "skip"
      ) {
        continue;
      }
      const matches = probeQuadIndex(
        index,
        candidates,
        subject.kind === "wildcard" ? null : subject.term,
        predicate.kind === "wildcard" ? null : predicate.term,
        object.kind === "wildcard" ? null : object.term,
        limits,
      );
      limits?.countWork(matches.length);
      for (const item of matches) {
        if (variableGraph && !sameRdfTerm(item.graph, graph!)) {
          continue;
        }
        check?.(item, binding);
        const size = limits?.quadSize(item) ?? 0;
        if (removed.add(size, () => quadDedupKey(item))) {
          remove(item);
        }
      }
    }
  }
}

/**
 * deleteScanPositions resolves the store scan for a delete template triple:
 * constants scan for their term, wildcard blank nodes and variables are
 * left open. The scan is identical for every solution, so it runs once per
 * triple instead of once per solution per triple.
 */
function deleteScanPositions(triple: Triple): {
  s: RdfTerm | null;
  p: RdfTerm | null;
  o: RdfTerm | null;
} {
  const position = (term: SparqlTerm): RdfTerm | null => {
    if (term.termType === "Variable" || term.termType === "BlankNode") {
      return null;
    }
    return convertTerm(term, null);
  };
  return {
    s: position(triple.subject),
    p: position(simplePredicate(triple.predicate)),
    o: position(triple.object),
  };
}
