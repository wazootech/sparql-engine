import type { Pattern } from "@/parser/sparql-parser.ts";
import {
  existsScope,
  type ExistsScope,
  namedGraphTerms,
} from "@/evaluator/exists-scope.ts";
import type { TermBinding } from "@/evaluator/join.ts";
import { sparqlTermToRdfTerm } from "@/term/mod.ts";
import type { BgpState } from "@/evaluator/evaluate-group.ts";
import { evaluateExistsGroup } from "@/evaluator/evaluate-exists-group.ts";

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
    return evaluateExistsGroup(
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
        const inner = evaluateExistsGroup(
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
        for (const graphTerm of namedGraphTerms(quads)) {
          const inner = evaluateExistsGroup(
            state,
            pattern.patterns,
            [binding],
            existsScope(scope, graphTerm, baseIri, limits),
          );
          for (const innerBinding of inner) {
            limits?.countRow(innerBinding);
            innerBinding[name.value] = graphTerm;
            result.push(innerBinding);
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
