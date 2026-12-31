export type {
  QueryPlan,
  PlannedPattern,
  PlanWarning,
  QueryWork,
} from "@/planner/query-plan.ts";
export type {
  ExplainRequest,
  SparqlAskResults,
  SparqlBinding,
  SparqlConstructResults,
  SparqlEngineInterface,
  SparqlRequest,
  SparqlResponse,
  SparqlSelectResults,
  SparqlValue,
} from "@/sparql-engine-interface.ts";
export type { LoadPolicy } from "@/evaluator/load-policy.ts";
export { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";
export { SparqlLimitError } from "@/sparql-limit-error.ts";
export type { SparqlLimitKind } from "@/sparql-limit-error.ts";
export { SparqlSyntaxError } from "@/parser/syntax-error.ts";
export type {
  WazooSparqlEngineOptions,
  WazooSparqlTransaction,
} from "@/wazoo-sparql-engine.ts";
export type {
  IriFunction,
  IriFunctionMap,
} from "@/evaluator/expression-evaluator.ts";
export type {
  PatternCompiler,
  PatternMatcher,
} from "@/evaluator/pattern-compiler.ts";
export { BaselineJoinCostEstimator } from "@/planner/join-cost-estimator.ts";
export type { JoinCostEstimator } from "@/planner/join-cost-estimator.ts";
export {
  DISTINCT_SAMPLE_CAP,
  PatternStatistics,
} from "@/planner/pattern-statistics.ts";
export type {
  PatternStats,
  StoreStatisticsHook,
} from "@/planner/pattern-statistics.ts";
export type { MatchAnyHook } from "@/store/match-any-hook.ts";
export type { ReadsNarrowlyHook } from "@/store/reads-narrowly-hook.ts";
export {
  DP_MAX_PATTERNS,
  searchBestJoinOrder,
} from "@/planner/join-order-search.ts";
export type { EstimatedJoinState } from "@/planner/join-order-search.ts";

export { MemoryStore, MemoryStream } from "@/store/memory-store.ts";
export { DataFactory, dataFactory } from "@/term/public.ts";
export { parseTurtleQuads } from "@/parser/turtle-parser.ts";
export type { ParseTurtleOptions } from "@/parser/turtle-parser.ts";
export { QuadLimitError } from "@/quad-limit-error.ts";
export { serializeJsonResults, serializeXmlResults } from "@/serialize/mod.ts";
export { serializeTurtle } from "@/serialize/turtle-writer.ts";
export type {
  TurtleFormat,
  TurtleWriterOptions,
} from "@/serialize/turtle-writer.ts";

export {
  canonicalizeRdfTerm,
  canonicalizeSparqlValue,
  compareNumericValues,
  compareRdfTerms,
  formatNumber,
  NUMERIC_DATATYPES,
  numericValue,
  rdfTermToSparqlValue,
  sameRdfTerm,
  sparqlTermToRdfTerm,
  termKey,
  XSD,
  XSD_BOOLEAN,
  XSD_DECIMAL,
  XSD_DOUBLE,
  XSD_FLOAT,
  XSD_INTEGER,
  XSD_STRING,
} from "@/term/mod.ts";
export type { CanonicalTerm } from "@/term/mod.ts";
