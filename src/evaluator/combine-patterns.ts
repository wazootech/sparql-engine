import type { Expression, Pattern } from "@/parser/sparql-parser.ts";
import { expressionContainsExists } from "@/evaluator/expression-utils.ts";
import { innerJoin, leftJoin, minus } from "@/evaluator/join.ts";
import type { TermBinding } from "@/evaluator/join.ts";
import {
  type BgpState,
  type GroupScope,
  evaluateGroup,
} from "@/evaluator/evaluate-group.ts";
import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import { MAX_LOOKUP_TERMS } from "@/evaluator/reads-together.ts";
import { SolutionTerms } from "@/evaluator/solution-terms.ts";
import {
  optionalExpressionFilter,
  scopedExistsContext,
} from "@/evaluator/exists-context.ts";

/**
 * termsBefore gives a group the terms of the solutions before it, unless they are
 * more than a store is asked for.
 */
function termsBefore(
  bindings: TermBinding[],
  outer: SolutionTerms | null,
  limits?: ExecutionLimits,
): SolutionTerms {
  return new SolutionTerms(bindings, outer, limits, MAX_LOOKUP_TERMS);
}

/** combinePatterns combines nested group solutions with incoming bindings. */
export async function combinePatterns(
  state: BgpState,
  pattern: Extract<Pattern, { type: "optional" | "minus" | "union" | "group" }>,
  bindings: TermBinding[],
  scope: GroupScope,
): Promise<TermBinding[]> {
  const { store, snapshot, stats, baseIri, limits } = scope;
  switch (pattern.type) {
    case "optional": {
      // The OPTIONAL group's own FILTER expressions are hoisted out and
      // evaluated against each merged binding (left joined with right), so
      // they may reference variables bound on either side — matching the
      // SPARQL LeftJoin(P1, P2, F) translation.
      const innerPatterns: Pattern[] = [];
      const filters: Expression[] = [];
      for (const inner of pattern.patterns) {
        if (inner.type === "filter") {
          filters.push(inner.expression);
        } else {
          innerPatterns.push(inner);
        }
      }
      const right = await evaluateGroup(
        state,
        innerPatterns,
        [{}],
        store,
        stats,
        baseIri,
        limits,
        // Not the terms known outside: this left side keeps unmatched rows.
        termsBefore(bindings, null, limits),
      );
      const context = filters.some(expressionContainsExists)
        ? scopedExistsContext(state, store, snapshot, baseIri, limits)
        : { baseIri, limits };
      return leftJoin(
        bindings,
        right,
        optionalExpressionFilter(state, filters, context),
        limits,
      ) as unknown as TermBinding[];
    }
    case "minus": {
      const right = await evaluateGroup(
        state,
        pattern.patterns,
        [{}],
        store,
        stats,
        baseIri,
        limits,
      );
      return minus(bindings, right, limits) as unknown as TermBinding[];
    }
    case "union": {
      // Each branch evaluates independently over the graph; the union is
      // the multiset concatenation of the branches, naturally joined with
      // the incoming solutions — matching Join(P, Union(Q1, Q2)).
      const branchResults: TermBinding[][] = [];
      const outer = termsBefore(bindings, scope.outer, limits);
      for (const branch of pattern.patterns) {
        branchResults.push(
          await evaluateGroup(
            state,
            [branch],
            [{}],
            store,
            stats,
            baseIri,
            limits,
            outer,
          ),
        );
      }
      return innerJoin(
        bindings,
        branchResults.flat(),
        limits,
      ) as unknown as TermBinding[];
    }
    case "group": {
      const groupResult = await evaluateGroup(
        state,
        pattern.patterns,
        [{}],
        store,
        stats,
        baseIri,
        limits,
        termsBefore(bindings, scope.outer, limits),
      );
      return innerJoin(
        bindings,
        groupResult,
        limits,
      ) as unknown as TermBinding[];
    }
  }
}
