import type {
  AskQuery,
  ConstructQuery,
  DescribeQuery,
  SelectQuery,
} from "@/parser/sparql-parser.ts";
import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { SparqlEvaluator } from "@/evaluator/sparql-evaluator.ts";

/** explainWhere follows the normal graph pattern dispatcher without projecting results. */
export async function explainWhere(
  evaluator: SparqlEvaluator,
  query: SelectQuery | AskQuery | DescribeQuery | ConstructQuery,
  limits: ExecutionLimits,
): Promise<void> {
  const bgpEvaluator = await evaluator.bgpEvaluatorFor(query.from, limits);
  const patterns = query.where ?? [];
  limits.planOnly = patterns.length === 1 && patterns[0].type === "bgp";
  await bgpEvaluator.evaluateBgp(patterns, query.base, limits);
}
