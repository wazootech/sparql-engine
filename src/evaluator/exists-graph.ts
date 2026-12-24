import type { Pattern } from "@/parser/sparql-parser.ts";
import type { RdfTerm } from "@/parser/rdf-terms.ts";
import {
  existsScope,
  type ExistsScope,
  namedGraphTerms,
} from "@/evaluator/exists-scope.ts";
import { readBoundTerm } from "@/evaluator/join-bindings.ts";
import type { TermBinding } from "@/evaluator/join.ts";
import { sparqlTermToRdfTerm } from "@/term/mod.ts";
import type { BgpState } from "@/evaluator/evaluate-group.ts";
import { joinNestedGroup } from "@/evaluator/evaluate-exists-group.ts";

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
    return joinNestedGroup(
      state,
      pattern.patterns,
      bindings,
      graphScope(scope, sparqlTermToRdfTerm(name)),
    );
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
        bound === undefined ? namedGraphTerms(quads) : [bound];
      for (const graphTerm of graphs) {
        const inside = graphScope(scope, graphTerm);
        // A bound term may name no graph, and then not even `{}` matches. A
        // partial snapshot holds a whole graph where a body needs no match.
        if (inside.candidates.length === 0) {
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
