import type { Pattern, SelectQuery } from "@/parser/sparql-parser.ts";
import { expressionContainsExists } from "@/evaluator/expression-utils.ts";
import { joinValues } from "@/evaluator/join-values.ts";
import { innerJoin } from "@/evaluator/join.ts";
import { extendSolution } from "@/evaluator/extend-solution.ts";
import {
  filterBindingsArray,
  mapBindingsArray,
} from "@/evaluator/binding-arrays.ts";
import type { TermBinding } from "@/evaluator/join.ts";
import type { BgpState, GroupScope } from "@/evaluator/evaluate-group.ts";
import { joinBgp } from "@/evaluator/join-bgp.ts";
import {
  existsContext,
  scopedExistsContext,
} from "@/evaluator/exists-context.ts";
import { combinePatterns } from "@/evaluator/combine-patterns.ts";
import { evaluateGraph } from "@/evaluator/evaluate-graph.ts";
import { selectBindings } from "@/evaluator/select-bindings.ts";

/**
 * evaluatePattern applies a single graph pattern to the current solutions.
 */
export async function evaluatePattern(
  state: BgpState,
  pattern: Pattern,
  bindings: TermBinding[],
  scope: GroupScope,
): Promise<TermBinding[]> {
  const { store, snapshot, stats, baseIri, limits } = scope;
  switch (pattern.type) {
    case "bgp":
      return await joinBgp(
        state,
        pattern.triples,
        bindings,
        store,
        snapshot,
        stats,
        limits,
      );
    case "filter": {
      const context = expressionContainsExists(pattern.expression)
        ? scopedExistsContext(state, store, snapshot, baseIri, limits)
        : existsContext(state, store, baseIri, limits);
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
    }
    case "optional":
    case "minus":
    case "union":
    case "group":
      return combinePatterns(state, pattern, bindings, scope);
    case "graph":
      return evaluateGraph(state, pattern, bindings, scope);
    case "values": {
      // VALUES data blocks are a multiset of rows naturally joined with
      // the incoming solutions (Join(P, Values(...))): a row's shared
      // variables must agree with the binding it extends, and duplicate
      // rows survive as duplicates.
      return joinValues(bindings, pattern.values, limits);
    }
    case "bind": {
      // BIND is Extend(P, var, expr) per SPARQL 1.1 §18.2.2.2: the
      // expression is evaluated per solution and the variable bound; an
      // evaluation error or a variable already bound (from an outer
      // scope) leaves the solution unchanged.
      const context = expressionContainsExists(pattern.expression)
        ? scopedExistsContext(state, store, snapshot, baseIri, limits)
        : existsContext(state, store, baseIri, limits);
      return mapBindingsArray(bindings, (binding) =>
        extendSolution(
          binding,
          pattern.variable.value,
          state.expressionEvaluator.evaluate(
            pattern.expression,
            binding,
            context,
          ),
          limits,
        ),
      );
    }
    case "service": {
      // The engine has no way to reach a remote endpoint. Running the
      // pattern locally would answer with the wrong dataset, so SERVICE
      // fails, and SERVICE SILENT leaves the solutions unchanged.
      if (pattern.silent) return bindings;
      throw new Error(
        "Unsupported SPARQL pattern: SERVICE (the engine cannot query a remote endpoint)",
      );
    }
    case "query": {
      // The subquery runs in the active graph, and GRAPH inside it still
      // selects from every named graph of the dataset.
      const subResults = await selectBindings(
        pattern as unknown as SelectQuery,
        state.evaluator.forStore(store),
        state.expressionEvaluator,
        { baseIri, limits },
      );
      return innerJoin(
        bindings,
        subResults,
        limits,
      ) as unknown as TermBinding[];
    }
    default:
      throw new Error(
        `Unsupported graph pattern type: ${(pattern as Pattern).type}`,
      );
  }
}
