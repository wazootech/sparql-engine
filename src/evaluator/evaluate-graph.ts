import type { RdfTerm } from "@/parser/rdf-terms.ts";
import type { Pattern, Triple } from "@/parser/sparql-parser.ts";
import { graphExists } from "@/graph-exists.ts";
import { GraphScopedStore, namedGraphs } from "@/quad-store.ts";
import { innerJoin } from "@/evaluator/join.ts";
import type { TermBinding } from "@/evaluator/join.ts";
import { collectExistsScans } from "@/evaluator/collect-exists-scans.ts";
import { patternListContainsExists } from "@/evaluator/pattern-list-contains-exists.ts";
import { requireQuadGraph } from "@/term/quad-narrow.ts";
import { sameRdfTerm, sparqlTermToRdfTerm } from "@/term/mod.ts";
import {
  type BgpState,
  type GroupScope,
  evaluateGroup,
} from "@/evaluator/evaluate-group.ts";

/** evaluateGraph evaluates a GRAPH clause over the selected named graphs. */
export async function evaluateGraph(
  state: BgpState,
  pattern: Extract<Pattern, { type: "graph" }>,
  bindings: TermBinding[],
  scope: GroupScope,
): Promise<TermBinding[]> {
  const { store, stats, baseIri, limits } = scope;
  // GRAPH <iri> evaluates the inner patterns against the named graph;
  // GRAPH ?g additionally enumerates every named graph in the dataset,
  // whichever graph is active (SPARQL 1.1 §18.6), and binds ?g to each.
  // Both join naturally with the incoming solutions. Evaluating the group
  // over the scoped store view keeps the whole inner pipeline (joins,
  // paths, OPTIONAL, MINUS, VALUES, BIND, nested GRAPH) graph-scoped
  // without any of them knowing.
  const graphName = pattern.name;
  // The type is read once as a plain string: after the guard the union
  // is exhausted, so there is no typed value left to read in the throw.
  const graphTermType: string = graphName.termType;
  if (graphTermType !== "NamedNode" && graphTermType !== "Variable") {
    throw new Error("Unsupported GRAPH name term type: " + graphTermType);
  }
  const graphTerms: RdfTerm[] = [];
  if (graphName.termType === "Variable") {
    for (const term of await namedGraphs(state.dataset, limits)) {
      graphTerms.push(term);
    }
    (store as GraphScopedStore).knownGraphs.noteAll(graphTerms);
  } else {
    graphTerms.push(sparqlTermToRdfTerm(graphName));
  }
  const results: TermBinding[] = [];
  const innerPatterns: Pattern[] = pattern.patterns ?? [
    {
      type: "bgp",
      triples: (pattern as unknown as { triples: Triple[] }).triples,
    },
  ];
  if (
    graphName.termType === "Variable" &&
    graphTerms.length > 0 &&
    patternListContainsExists(innerPatterns)
  ) {
    // One read for every graph, which the groups below then find.
    await state.evaluator.prepareExistsIndex(
      () => collectExistsScans([pattern], null),
      limits,
    );
  }
  for (const graphTerm of graphTerms) {
    const scopedStore = new GraphScopedStore(
      store,
      requireQuadGraph(graphTerm),
    );
    const inner = await evaluateGroup(
      state,
      innerPatterns,
      [{}],
      scopedStore,
      stats,
      baseIri,
      limits,
    );
    // Graph(IRI, P) is empty when the IRI names no graph of the dataset
    // (§18.6). Ask only once P has solutions, since most need a quad from it.
    if (
      graphName.termType === "NamedNode" &&
      inner.length > 0 &&
      !(await graphExists(
        scopedStore,
        scope.snapshot ?? state.evaluator.keptExistsSnapshot(),
        limits,
      ))
    ) {
      continue;
    }
    for (const binding of inner) {
      if (graphName.termType === "Variable") {
        // Annotated because an unbound variable reads as undefined and
        // the native compiler (scriptc) lays out the declared type.
        const existing: RdfTerm | undefined = binding[graphName.value];
        if (existing !== undefined && !sameRdfTerm(existing, graphTerm)) {
          continue;
        }
        const extended = { ...binding, [graphName.value]: graphTerm };
        limits?.countRow(extended);
        results.push(extended);
      } else {
        results.push(binding);
      }
    }
  }
  return innerJoin(bindings, results, limits) as unknown as TermBinding[];
}
