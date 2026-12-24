import type { Pattern } from "@/parser/sparql-parser.ts";
import {
  existsScope,
  type ExistsScope,
  namedGraphTerms,
} from "@/evaluator/exists-scope.ts";
import type { TermBinding } from "@/evaluator/join.ts";
import { describedGraphs } from "@/query-dataset.ts";
import { sameRdfTerm, sparqlTermToRdfTerm } from "@/term/mod.ts";
import type { BgpState } from "@/evaluator/evaluate-group.ts";
import { evaluateExistsGroup } from "@/evaluator/evaluate-exists-group.ts";

/**
 * existsNamedGraph probes one graph, which has no solutions unless it is a
 * named graph of the dataset: FROM NAMED lists it, or it holds a quad.
 */
function existsNamedGraph(
  state: BgpState,
  patterns: Pattern[],
  bindings: TermBinding[],
  scope: ExistsScope,
): TermBinding[] {
  const described = describedGraphs(state.dataset);
  const exists =
    described === null
      ? scope.candidates.length > 0
      : described.some((name) => sameRdfTerm(name, scope.graph));
  return exists ? evaluateExistsGroup(state, patterns, bindings, scope) : [];
}

/** existsGraph probes named graphs within an EXISTS expression. */
export function existsGraph(
  state: BgpState,
  pattern: Extract<Pattern, { type: "graph" }>,
  bindings: TermBinding[],
  scope: ExistsScope,
): TermBinding[] {
  const { quads, baseIri, limits } = scope;
  const name = pattern.name;
  // Read the type once as a plain string: both arms below are known
  // term shapes, so the fallthrough throw has no typed value left to
  // read from (and scriptc has no layout for reading through a cast of
  // the empty type).
  const nameTermType: string = name.termType;
  if (name.termType === "NamedNode") {
    return existsNamedGraph(
      state,
      pattern.patterns,
      bindings,
      existsScope(scope, sparqlTermToRdfTerm(name), baseIri, limits),
    );
  }
  if (name.termType === "Variable") {
    // GRAPH ?g with ?g already bound from outside restricts the scope
    // to that graph (Join semantics); otherwise every named graph is
    // enumerated and ?g bound per match.
    const result: TermBinding[] = [];
    for (const binding of bindings) {
      const boundGraph = binding[name.value];
      if (boundGraph !== undefined) {
        const inner = existsNamedGraph(
          state,
          pattern.patterns,
          [binding],
          existsScope(scope, boundGraph, baseIri, limits),
        );
        for (const innerBinding of inner) {
          result.push(innerBinding);
        }
      } else {
        limits?.countWork(quads.length);
        const graphs = describedGraphs(state.dataset) ?? namedGraphTerms(quads);
        for (const graphTerm of graphs) {
          const inner = evaluateExistsGroup(
            state,
            pattern.patterns,
            [binding],
            existsScope(scope, graphTerm, baseIri, limits),
          );
          for (const innerBinding of inner) {
            limits?.countRow(innerBinding);
            // A copy: a group that binds nothing returns the outer solution.
            result.push({ ...innerBinding, [name.value]: graphTerm });
          }
        }
      }
    }
    return result;
  }
  throw new Error(
    "Unsupported GRAPH name term type inside EXISTS: " + nameTermType,
  );
}
