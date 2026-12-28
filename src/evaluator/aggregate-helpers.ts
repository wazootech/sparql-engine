import type { CountedKeys } from "@/evaluator/counted-keys.ts";
import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { RdfTerm } from "@/parser/rdf-terms.ts";
import {
  compareRdfTerms,
  DataFactory,
  termKey,
  XSD_STRING,
} from "@/term/mod.ts";
import type { AggregateExpression } from "@/parser/sparql-parser.ts";
import type { TermBinding } from "@/evaluator/join.ts";

const { literal, namedNode } = DataFactory;

export function minMaxAggregate(
  aggregation: "min" | "max",
  defined: RdfTerm[],
  limits?: ExecutionLimits,
): RdfTerm | undefined {
  if (defined.length === 0) {
    return undefined;
  }
  let best = defined[0];
  for (const value of defined) {
    limits?.countReading(value);
    limits?.countReading(best);
    const comparison = compareRdfTerms(value, best);
    if (aggregation === "min" ? comparison < 0 : comparison > 0) {
      best = value;
    }
  }
  return best;
}

/**
 * groupConcat implements GROUP_CONCAT: the values' lexical forms joined by the
 * separator. SPARQL 1.1 §18.5.1.7 joins strings, so an IRI, a blank node, or a
 * triple term is a type error that leaves the aggregate unbound, as Oxigraph
 * does. GROUP_CONCAT(STR(?x)) still joins IRIs.
 */
export function groupConcat(
  separator: string | undefined,
  defined: RdfTerm[],
  limits?: ExecutionLimits,
): RdfTerm | undefined {
  const parts: string[] = [];
  for (const value of defined) {
    if (value.termType !== "Literal") {
      return undefined;
    }
    parts.push(value.value);
  }
  const between = separator ?? " ";
  let length = between.length * parts.length;
  for (const part of parts) {
    length += part.length;
  }
  limits?.countText(length);
  return literal(parts.join(between), namedNode(XSD_STRING));
}

/**
 * WILDCARD_MARKER stands in for COUNT(*) arguments; only count uses it.
 */
export const WILDCARD_MARKER: RdfTerm = DataFactory.namedNode(
  "urn:wazoo:aggregate-wildcard",
);

/**
 * isAggregateWildcard detects the COUNT(*) form, which sparqljs represents
 * as an empty object (a Wildcard) rather than an expression.
 */
export function isAggregateWildcard(aggregate: AggregateExpression): boolean {
  return aggregate.wildcard === true;
}

/**
 * solutionKey renders a binding as a deterministic string for DISTINCT *
 * counting, without what the query's own blank nodes matched.
 */
export function solutionKey(solution: TermBinding): string {
  return Object.keys(solution)
    .filter((name) => !name.startsWith("_:"))
    .sort()
    .map((name) => `${name}=${termKey(solution[name])}`)
    .join("|");
}

/** isNew tells whether DISTINCT has not seen a value, or a whole solution. */
export function isNew(
  seen: CountedKeys,
  solution: TermBinding,
  value: RdfTerm | undefined,
  wildcard: boolean,
  limits?: ExecutionLimits,
): boolean {
  if (wildcard) {
    return seen.add(limits?.rowSize(solution) ?? 0, () =>
      solutionKey(solution),
    );
  }
  return seen.add(limits?.termSize(value ?? null) ?? 0, () =>
    value === undefined ? "\u0001" : termKey(value),
  );
}
