/**
 * update-template.ts reads the templates of updates, and the work that those of
 * updates and CONSTRUCT take.
 */

import type { RdfTerm } from "@/parser/rdf-terms.ts";
import type {
  Pattern,
  Term as SparqlTerm,
  Triple,
} from "@/parser/sparql-parser.ts";
import type { TermBinding } from "@/evaluator/bgp-evaluator.ts";
import { expandReifiedTriples } from "@/evaluator/reified.ts";
import { simplePredicate } from "@/quad-store.ts";
import { sparqlTermToRdfTerm } from "@/term/mod.ts";

/** templateTriples lists the triples of a BGP or named-graph template. */
export function templateTriples(pattern: Pattern): Triple[] {
  const template = pattern as unknown as {
    triples?: Triple[];
    patterns?: { triples?: Triple[] }[];
  };
  // Separate statements: the native compiler rejects this as one `??` chain.
  const own = template.triples;
  if (own !== undefined) {
    return own;
  }
  const triples: Triple[] = [];
  for (const inner of template.patterns ?? []) {
    for (const triple of inner.triples ?? []) {
      triples.push(triple);
    }
  }
  return triples;
}

/** TRIPLE_WORK is the work of filling in a triple, without its terms. */
const TRIPLE_WORK = 4;

/** BUILT_TERM_WORK is the work of building a blank node or a triple term. */
const BUILT_TERM_WORK = 8;

/** termWork returns the work of filling in one term, parts included. */
function termWork(term: SparqlTerm): number {
  if (term.termType === "Quad") {
    return (
      BUILT_TERM_WORK +
      termWork(term.subject) +
      termWork(term.predicate) +
      termWork(term.object)
    );
  }
  return term.termType === "BlankNode" ? BUILT_TERM_WORK : 1;
}

/** triplesWork returns the work of filling in triples for one solution. */
export function triplesWork(triples: Triple[]): number {
  let work = 0;
  for (const triple of triples) {
    work +=
      TRIPLE_WORK +
      termWork(triple.subject) +
      termWork(simplePredicate(triple.predicate)) +
      termWork(triple.object);
  }
  return work;
}

/** templateWork returns the work of filling in templates for one solution. */
export function templateWork(patterns: Pattern[]): number {
  let work = 1;
  for (const pattern of patterns) {
    work += triplesWork(expandReifiedTriples(templateTriples(pattern)));
  }
  return work;
}

/**
 * templateGraph resolves a template's graph name against one solution. A
 * variable that is unbound, or bound to a term that cannot name a graph, gives
 * null: the template's triples are left out for that solution.
 */
export function templateGraph(
  name: SparqlTerm,
  binding: TermBinding,
): RdfTerm | null {
  if (name.termType !== "Variable") {
    return sparqlTermToRdfTerm(name);
  }
  const bound = binding[name.value];
  if (bound === undefined) {
    return null;
  }
  return bound.termType === "NamedNode" || bound.termType === "BlankNode"
    ? bound
    : null;
}
