import type { Expression, Pattern } from "@/parser/sparql-parser.ts";
import type { ExpressionEvaluationContext } from "@/evaluator/expression-evaluator.ts";
import type { ExistsScope } from "@/evaluator/exists-scope.ts";
import { joinValues } from "@/evaluator/join-values.ts";
import { innerJoin, leftJoin, minus } from "@/evaluator/join.ts";
import { extendSolution } from "@/evaluator/extend-solution.ts";
import {
  filterBindingsArray,
  mapBindingsArray,
} from "@/evaluator/binding-arrays.ts";
import type { TermBinding } from "@/evaluator/join.ts";
import type { BgpState } from "@/evaluator/evaluate-group.ts";
import { optionalExpressionFilter } from "@/evaluator/exists-context.ts";
import {
  evaluateExistsScoped,
  evaluateNestedGroup,
  groupPatterns,
  joinNestedGroup,
} from "@/evaluator/evaluate-exists-group.ts";
import {
  agreeingRows,
  subqueryScope,
  visibleBinding,
} from "@/evaluator/exists-outer.ts";
import { readBoundTerm } from "@/evaluator/join-bindings.ts";
import { existsTriples } from "@/evaluator/exists-triples.ts";
import { existsGraph } from "@/evaluator/exists-graph.ts";
import { existsQuery } from "@/evaluator/exists-query.ts";

/** evaluateExistsPattern applies one operator within an EXISTS probe. */
export function evaluateExistsPattern(
  state: BgpState,
  pattern: Pattern,
  bindings: TermBinding[],
  scope: ExistsScope,
): TermBinding[] {
  const { baseIri, limits } = scope;
  limits?.countPattern();
  const context: ExpressionEvaluationContext = {
    evaluateExists: (subPattern, solution) =>
      evaluateExistsScoped(state, subPattern, solution, scope),
    baseIri,
    limits,
  };
  // The dispatch arms are exhaustive, so the default arm has no typed
  // pattern left to read a discriminant from; keep it as a plain string.
  const patternType: string = pattern.type;
  switch (pattern.type) {
    case "bgp":
      return existsTriples(pattern, bindings, scope);
    case "filter":
      return filterBindingsArray(
        bindings,
        (binding) =>
          state.expressionEvaluator.filterPasses(
            pattern.expression,
            visibleBinding(binding, scope),
            context,
          ),
        limits,
      );
    case "graph":
      return existsGraph(state, pattern, bindings, scope);
    case "bind":
      return mapBindingsArray(bindings, (binding) => {
        const name = pattern.variable.value;
        const visible = visibleBinding(binding, scope);
        // A variable of the outer solution keeps its term.
        const value =
          readBoundTerm(visible, name) === undefined
            ? state.expressionEvaluator.evaluate(
                pattern.expression,
                visible,
                context,
              )
            : undefined;
        const extended = extendSolution(binding, name, value, limits);
        limits?.blankNodes.keep(visible, extended);
        return extended;
      });
    case "values":
      return agreeingRows(joinValues(bindings, pattern.values, limits), scope);
    case "optional": {
      // The OPTIONAL group's own FILTER expressions are hoisted out and
      // evaluated against each merged binding (left joined with right), so
      // they may reference variables bound on either side — mirroring the
      // main path's LeftJoin(P1, P2, F) translation over the same join.ts
      // primitives.
      const innerPatterns: Pattern[] = [];
      const filters: Expression[] = [];
      for (const inner of pattern.patterns) {
        if (inner.type === "filter") {
          filters.push(inner.expression);
        } else {
          innerPatterns.push(inner);
        }
      }
      const right = evaluateNestedGroup(state, innerPatterns, bindings, scope);
      const filter = optionalExpressionFilter(state, filters, context);
      return leftJoin(
        bindings,
        right,
        filter && ((merged) => filter(visibleBinding(merged, scope))),
        limits,
      ) as unknown as TermBinding[];
    }
    case "minus": {
      const right = evaluateNestedGroup(
        state,
        pattern.patterns,
        bindings,
        scope,
      );
      return minus(bindings, right, limits) as unknown as TermBinding[];
    }
    case "union": {
      // Each branch evaluates on its own over the graph scope; the union
      // is the multiset concatenation of the branches, naturally joined
      // with the incoming solutions — mirroring Join(P, Union(Q1, Q2)).
      const branchResults: TermBinding[][] = [];
      for (const branch of pattern.patterns) {
        branchResults.push(
          evaluateNestedGroup(state, groupPatterns(branch), bindings, scope),
        );
      }
      return innerJoin(
        bindings,
        branchResults.flat(),
        limits,
      ) as unknown as TermBinding[];
    }
    case "group":
      return joinNestedGroup(state, pattern.patterns, bindings, scope);
    case "query":
      return agreeingRows(
        existsQuery(state, pattern, bindings, subqueryScope(scope, pattern)),
        scope,
      );
    default:
      throw new Error(
        `Unsupported graph pattern inside EXISTS: ` + patternType,
      );
  }
}
