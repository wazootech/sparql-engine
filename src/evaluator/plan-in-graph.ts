import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { RdfTerm } from "@/parser/rdf-terms.ts";
import { patternText } from "@/planner/pattern-text.ts";

/**
 * planInGraph evaluates a group and, for `explain`, names the graph in each scan
 * that it records. Groups are evaluated one after another, so what is recorded
 * meanwhile belongs to this one.
 */
export async function planInGraph<Result>(
  limits: ExecutionLimits | undefined,
  graph: RdfTerm,
  evaluate: () => Promise<Result>,
): Promise<Result> {
  const plan = limits?.plan;
  if (limits === undefined || plan === undefined) return evaluate();
  const { patterns, warnings, work } = plan;
  limits.plan = { patterns, warnings, work, graph: patternText(graph) };
  try {
    return await evaluate();
  } finally {
    limits.plan = plan;
  }
}
