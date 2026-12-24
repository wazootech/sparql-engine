import type { Expression, Pattern } from "@/parser/sparql-parser.ts";
import type { ExpressionEvaluationContext } from "@/evaluator/expression-evaluator.ts";
import type { ExistsScope } from "@/evaluator/exists-scope.ts";
import { joinValues } from "@/evaluator/join-values.ts";
import { innerJoin, leftJoin } from "@/evaluator/join.ts";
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
import { assigningScope } from "@/evaluator/exists-assigned.ts";
import { existsMinus } from "@/evaluator/exists-joins.ts";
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
            binding,
            context,
          ),
        limits,
      );
    case "graph":
      return existsGraph(state, pattern, bindings, scope);
    case "bind": {
      const { replaced } = scope;
      const reads = Object.keys(replaced).length > 0;
      return mapBindingsArray(bindings, (binding) => {
        const row = reads ? { ...replaced, ...binding } : binding;
        // BNODE("a") is the same node for `row` as for the solution it copies.
        limits?.blankNodes.keep(binding, row);
        const term = state.expressionEvaluator.evaluate(
          pattern.expression,
          row,
          context,
        );
        limits?.blankNodes.keep(row, binding);
        return extendSolution(binding, pattern.variable.value, term, limits);
      });
    }
    case "values":
      return joinValues(bindings, pattern.values, limits);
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
      const right = evaluateNestedGroup(
        state,
        innerPatterns,
        bindings,
        assigningScope(innerPatterns, scope),
      );
      return leftJoin(
        bindings,
        right,
        optionalExpressionFilter(state, filters, context),
        limits,
      ) as unknown as TermBinding[];
    }
    case "minus": {
      const inside = assigningScope(pattern.patterns, scope);
      const right = evaluateNestedGroup(
        state,
        pattern.patterns,
        bindings,
        inside,
      );
      return existsMinus(bindings, right, inside);
    }
    case "union": {
      // Each branch evaluates on its own over the graph scope; the union
      // is the multiset concatenation of the branches, naturally joined
      // with the incoming solutions — mirroring Join(P, Union(Q1, Q2)).
      const branchResults: TermBinding[][] = [];
      for (const branch of pattern.patterns) {
        const patterns = groupPatterns(branch);
        const inside = assigningScope(patterns, scope);
        branchResults.push(
          evaluateNestedGroup(state, patterns, bindings, inside),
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
      return existsQuery(state, pattern, bindings, scope);
    default:
      throw new Error(
        `Unsupported graph pattern inside EXISTS: ` + patternType,
      );
  }
}
