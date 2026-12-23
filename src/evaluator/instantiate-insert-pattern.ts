import type {
  RdfBlankNode,
  RdfQuad,
  RdfQuadGraph,
  RdfQuadObject,
  RdfQuadPredicate,
  RdfQuadSubject,
  RdfTerm,
} from "@/parser/rdf-terms.ts";
import type {
  Pattern,
  Term as SparqlTerm,
  Triple,
} from "@/parser/sparql-parser.ts";
import type { TermBinding } from "@/evaluator/bgp-evaluator.ts";
import { simplePredicate } from "@/quad-store.ts";
import { expandReifiedTriples } from "@/evaluator/reified.ts";
import { isTemplateTriple } from "@/evaluator/query-forms.ts";
import { templateGraph, templateTriples } from "@/evaluator/update-template.ts";
import { DataFactory } from "@/term/data-factory.ts";
import { freshBlankNode } from "@/term/fresh-blank-node.ts";
import { convertTerm } from "@/evaluator/pattern-quads.ts";
import type { ResolvedTemplateTerm } from "@/evaluator/resolve-delete-term.ts";

const { quad, defaultGraph } = DataFactory;

/**
 * instantiateInsertPattern builds the quads to insert for one solution.
 * Unbound variables skip the triple; blank nodes are fresh per solution but
 * consistent across the templates of that solution.
 */
export function instantiateInsertPattern(
  pattern: Pattern,
  binding: TermBinding,
  bnodeMap: Map<string, RdfBlankNode>,
  withGraph: RdfTerm | null = null,
): RdfQuad[] {
  const graph =
    pattern.type === "graph"
      ? templateGraph(pattern.name, binding)
      : (withGraph ?? defaultGraph());
  if (graph === null) {
    return [];
  }
  const quads: RdfQuad[] = [];
  const rawTriples: Triple[] = templateTriples(pattern);
  for (const triple of expandReifiedTriples(rawTriples)) {
    const subject = resolveInsertTerm(triple.subject, binding, bnodeMap);
    const predicate = resolveInsertTerm(
      simplePredicate(triple.predicate),
      binding,
      bnodeMap,
    );
    const object = resolveInsertTerm(triple.object, binding, bnodeMap);
    if (
      subject.kind !== "value" ||
      predicate.kind !== "value" ||
      object.kind !== "value" ||
      !isTemplateTriple(subject.term, predicate.term, object.term)
    ) {
      continue;
    }
    quads.push(
      quad(
        subject.term as RdfQuadSubject,
        predicate.term as RdfQuadPredicate,
        object.term as RdfQuadObject,
        graph as RdfQuadGraph,
      ),
    );
  }
  return quads;
}

/**
 * resolveInsertTerm resolves one template position for insertion. Variables
 * come from the binding (unbound skips the triple); blank nodes mint a
 * fresh term per solution; constants resolve to their term.
 */
function resolveInsertTerm(
  term: SparqlTerm,
  binding: TermBinding,
  bnodeMap: Map<string, RdfBlankNode>,
): ResolvedTemplateTerm {
  if (term.termType === "Variable") {
    const bound = binding[term.value];
    if (!bound) {
      return { kind: "skip" };
    }
    return {
      kind: "value",
      term: bound,
    };
  }
  if (term.termType === "BlankNode") {
    const existing = bnodeMap.get(term.value);
    if (existing !== undefined) {
      return { kind: "value", term: existing };
    }
    const fresh = freshBlankNode();
    bnodeMap.set(term.value, fresh);
    return { kind: "value", term: fresh };
  }
  if (term.termType === "Quad") {
    const s = resolveInsertTerm(term.subject, binding, bnodeMap);
    const p = resolveInsertTerm(term.predicate, binding, bnodeMap);
    const o = resolveInsertTerm(term.object, binding, bnodeMap);
    if (
      s.kind !== "value" ||
      p.kind !== "value" ||
      o.kind !== "value" ||
      !isTemplateTriple(s.term, p.term, o.term)
    ) {
      return { kind: "skip" };
    }
    return {
      kind: "value",
      term: quad(
        s.term as RdfQuadSubject,
        p.term as RdfQuadPredicate,
        o.term as RdfQuadObject,
      ),
    };
  }
  return { kind: "value", term: convertTerm(term, null) };
}
