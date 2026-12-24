import { type ExistsScan, wholeGraph } from "@/evaluator/exists-scan.ts";
import { needsMatch } from "@/evaluator/needs-match.ts";
import { pathExistsScans } from "@/evaluator/path-exists-scans.ts";
import { isPropertyPath } from "@/evaluator/path-types.ts";
import { expandReifiedTriples } from "@/evaluator/reified.ts";
import { patternConstant } from "@/evaluator/scan-entry.ts";
import type { RdfTerm } from "@/parser/rdf-terms.ts";
import type {
  Expression,
  Pattern,
  SelectQuery,
  Term as SparqlTerm,
  Triple,
} from "@/parser/sparql-parser.ts";
import { sparqlTermToRdfTerm } from "@/term/mod.ts";

/** ScanWalk is where a walk is and what it has found. */
interface ScanWalk {
  /** graph is the active graph, or null for any graph. */
  graph: RdfTerm | null;
  /** inExists tells that the patterns are evaluated over the snapshot. */
  inExists: boolean;
  scans: ExistsScan[];
}

/**
 * collectExistsScans returns the scans that hold every quad an EXISTS in these
 * patterns can look at, at any depth. Only constants narrow a scan: a variable
 * of the outer solution reads what a join on it would.
 */
export function collectExistsScans(
  patterns: Pattern[],
  graph: RdfTerm | null,
): ExistsScan[] {
  const scans: ExistsScan[] = [];
  walkPatterns(patterns, { graph, inExists: false, scans });
  return scans;
}

/** collectModifierScans does the same for a query's expressions outside WHERE. */
export function collectModifierScans(
  query: SelectQuery,
  graph: RdfTerm | null,
): ExistsScan[] {
  const scans: ExistsScan[] = [];
  walkModifiers(query, { graph, inExists: false, scans });
  return scans;
}

function walkPatterns(patterns: Pattern[], walk: ScanWalk): void {
  for (const pattern of patterns) {
    walkPattern(pattern, walk);
  }
}

function walkPattern(pattern: Pattern, walk: ScanWalk): void {
  switch (pattern.type) {
    case "bgp":
      if (walk.inExists) {
        for (const triple of expandReifiedTriples(pattern.triples)) {
          addTripleScans(triple, walk);
        }
      }
      return;
    case "filter":
    case "bind":
      walkExpression(pattern.expression, walk);
      return;
    case "optional":
    case "minus":
    case "union":
    case "group":
      walkPatterns(pattern.patterns, walk);
      return;
    case "graph": {
      const { name } = pattern;
      const graph =
        name.termType === "NamedNode" ? sparqlTermToRdfTerm(name) : null;
      const patterns = pattern.patterns ?? [];
      if (walk.inExists && !needsMatch(patterns)) {
        walk.scans.push(wholeGraph(graph));
      }
      walkPatterns(patterns, { ...walk, graph });
      return;
    }
    case "query": {
      const query = pattern as unknown as SelectQuery;
      walkPatterns(query.where ?? [], walk);
      walkModifiers(query, walk);
      return;
    }
    default:
      return;
  }
}

function walkModifiers(query: SelectQuery, walk: ScanWalk): void {
  for (const item of query.variables) {
    if ("expression" in item) {
      walkExpression(item.expression, walk);
    }
  }
  for (const { expression } of query.group ?? []) {
    walkExpression(expression, walk);
  }
  for (const expression of query.having ?? []) {
    walkExpression(expression, walk);
  }
  for (const { expression } of query.order ?? []) {
    walkExpression(expression, walk);
  }
}

function walkExpression(expression: Expression, walk: ScanWalk): void {
  if ("termType" in expression) {
    return;
  }
  switch (expression.type) {
    case "exists":
      walkPatterns(expression.patterns, { ...walk, inExists: true });
      return;
    case "membership":
      walkExpression(expression.subject, walk);
      expression.candidates.forEach((item) => walkExpression(item, walk));
      return;
    case "operation":
    case "functionCall":
      expression.args.forEach((item) => walkExpression(item, walk));
      return;
    case "aggregate":
      if (expression.wildcard !== true && expression.expression !== undefined) {
        walkExpression(expression.expression as Expression, walk);
      }
  }
}

function addTripleScans(triple: Triple, { graph, scans }: ScanWalk): void {
  const subject = scanConstant(triple.subject);
  const object = scanConstant(triple.object);
  const { predicate } = triple;
  if (isPropertyPath(predicate)) {
    scans.push(...pathExistsScans(predicate, { subject, object, graph }));
    return;
  }
  scans.push({ subject, predicate: patternConstant(predicate), object, graph });
}

/** scanConstant leaves a triple term open: it may hold variables. */
function scanConstant(term: SparqlTerm): RdfTerm | null {
  return term.termType === "Quad" ? null : patternConstant(term);
}
