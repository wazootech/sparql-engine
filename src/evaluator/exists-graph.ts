import type { Pattern } from "@/parser/sparql-parser.ts";
import type { RdfTerm } from "@/parser/rdf-terms.ts";
import {
  existsScope,
  type ExistsScope,
  namedGraphTerms,
} from "@/evaluator/exists-scope.ts";
import { readBoundTerm } from "@/evaluator/join-bindings.ts";
import type { TermBinding } from "@/evaluator/join.ts";
import { describedGraphs } from "@/query-dataset.ts";
import { sameRdfTerm, sparqlTermToRdfTerm } from "@/term/mod.ts";
import type { BgpState } from "@/evaluator/evaluate-group.ts";
import { joinNestedGroup } from "@/evaluator/evaluate-exists-group.ts";

/**
 * isNamedGraph reports whether the graph of a scope is a named graph of the
 * dataset: FROM NAMED lists it, or it holds a quad. A partial snapshot answers
 * this too: it holds the whole graph where a body needs no match, and any other
 * body has no solutions without a quad of the graph.
 */
function isNamedGraph(state: BgpState, scope: ExistsScope): boolean {
  const described = describedGraphs(state.dataset);
  if (described === null) {
    return scope.candidates.length > 0;
  }
  scope.limits?.countWork(described.length);
  return described.some((name) => sameRdfTerm(name, scope.graph));
}

/** existsGraph probes named graphs within an EXISTS expression. */
export function existsGraph(
  state: BgpState,
  pattern: Extract<Pattern, { type: "graph" }>,
  bindings: TermBinding[],
  scope: ExistsScope,
): TermBinding[] {
  const { quads, limits } = scope;
  const name = pattern.name;
  // Read the type once as a plain string: both arms below are known
  // term shapes, so the fallthrough throw has no typed value left to
  // read from (and scriptc has no layout for reading through a cast of
  // the empty type).
  const nameTermType: string = name.termType;
  if (name.termType === "NamedNode") {
    const inside = graphScope(scope, sparqlTermToRdfTerm(name));
    return isNamedGraph(state, inside)
      ? joinNestedGroup(state, pattern.patterns, bindings, inside)
      : [];
  }
  if (name.termType === "Variable") {
    // GRAPH ?g with ?g already bound from outside restricts the scope
    // to that graph (Join semantics); otherwise every named graph is
    // enumerated and ?g bound per match.
    const result: TermBinding[] = [];
    for (const binding of bindings) {
      const bound = readBoundTerm(binding, name.value);
      if (bound === undefined) {
        limits?.countWork(quads.length);
      }
      const graphs: RdfTerm[] =
        bound === undefined
          ? (describedGraphs(state.dataset) ?? namedGraphTerms(quads))
          : [bound];
      for (const graphTerm of graphs) {
        const inside = graphScope(scope, graphTerm);
        // The listed graphs exist, but a bound term may name no graph.
        if (bound !== undefined && !isNamedGraph(state, inside)) {
          continue;
        }
        const row: TermBinding = { ...binding, [name.value]: graphTerm };
        limits?.countRow(row);
        const inner = joinNestedGroup(state, pattern.patterns, [row], inside);
        for (const innerBinding of inner) {
          result.push(innerBinding);
        }
      }
    }
    return result;
  }
  throw new Error(
    "Unsupported GRAPH name term type inside EXISTS: " + nameTermType,
  );
}

/** graphScope moves a scope to another graph and keeps its outer solution. */
function graphScope(scope: ExistsScope, graph: RdfTerm): ExistsScope {
  const { solution, replaced, baseIri, limits } = scope;
  return { ...existsScope(scope, graph, baseIri, limits), solution, replaced };
}
