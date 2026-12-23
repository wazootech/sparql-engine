import type {
  RdfBlankNode,
  RdfQuad,
  RdfQuadObject,
  RdfQuadPredicate,
  RdfQuadSubject,
  RdfTerm,
} from "@/parser/rdf-terms.ts";
import type {
  ConstructQuery,
  Term as SparqlTerm,
} from "@/parser/sparql-parser.ts";
import type { SparqlConstructResults } from "@/sparql-engine-interface.ts";
import { isTemplateTriple } from "@/evaluator/query-forms.ts";
import { expandReifiedTriples } from "@/evaluator/reified.ts";
import { triplesWork } from "@/evaluator/update-template.ts";
import { CountedKeys } from "@/evaluator/counted-keys.ts";
import { QUAD_BYTES } from "@/evaluator/term-size.ts";
import type { TermBinding } from "@/evaluator/bgp-evaluator.ts";
import { simplePredicate } from "@/quad-store.ts";
import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import { sparqlTermToRdfTerm, termKey } from "@/term/mod.ts";
import { DataFactory } from "@/term/data-factory.ts";
import { freshBlankNode } from "@/term/fresh-blank-node.ts";

/** constructResults instantiates the template with fresh blank nodes per solution. */
export function constructResults(
  triples: NonNullable<ConstructQuery["template"]>,
  bindings: readonly TermBinding[],
  limits?: ExecutionLimits,
): SparqlConstructResults {
  // Reified-triple templates (`<< s p o >>`, annotation `{| ... |}`)
  // expand into a reifier blank node joined to its `rdf:reifies` triple
  // term, so the template instantiates the RDF 1.2 reifier representation.
  const template = expandReifiedTriples(triples);
  const work = triplesWork(template);

  // SPARQL 1.1 §16.2: the CONSTRUCT result is an RDF graph — a set of
  // triples — so duplicate instantiations collapse. The template
  // instantiations are emitted per solution straight into the dedup set
  // (issue #74 lazy slice): the intermediate full-instantiation array is
  // never materialized, so peak holds the dedup key set plus the graph
  // instead of that plus every constructed quad.
  const seen = new CountedKeys(limits);
  const graph: RdfQuad[] = [];
  for (const binding of bindings) {
    // Blank nodes in a CONSTRUCT template are fresh per solution mapping
    // (SPARQL 1.1 §16.2.1): the parser expands RDF collections and _:b
    // template terms into shared labels, so remap them per binding.
    const bnodeMap = new Map<string, RdfBlankNode>();
    limits?.countWork(work);
    for (const t of template) {
      const s = resolveConstructTerm(t.subject, binding, bnodeMap);
      const p = resolveConstructTerm(
        simplePredicate(t.predicate),
        binding,
        bnodeMap,
      );
      const o = resolveConstructTerm(t.object, binding, bnodeMap);

      if (s && p && o && isTemplateTriple(s, p, o)) {
        const quad = DataFactory.quad(
          s as RdfQuadSubject,
          p as RdfQuadPredicate,
          o as RdfQuadObject,
        );
        limits?.countRows(1);
        if (seen.add(limits?.quadSize(quad) ?? 0, () => termKey(quad))) {
          limits?.countBytes(QUAD_BYTES);
          graph.push(quad);
        }
      }
    }
  }
  return { quads: graph };
}

function resolveConstructTerm(
  term: SparqlTerm,
  binding: TermBinding,
  bnodeMap: Map<string, RdfBlankNode>,
): RdfTerm | null {
  if (term.termType === "Variable") {
    const bound = binding[term.value];
    if (bound) {
      return bound;
    }
    return null;
  }
  if (term.termType === "BlankNode") {
    const existing = bnodeMap.get(term.value);
    if (existing !== undefined) {
      return existing;
    }
    const fresh = freshBlankNode();
    bnodeMap.set(term.value, fresh);
    return fresh;
  }
  if (term.termType === "Quad") {
    // A triple term in a template resolves its three positions recursively,
    // so embedded variables and nested quoted triples instantiate per
    // solution.
    const s = resolveConstructTerm(term.subject, binding, bnodeMap);
    const p = resolveConstructTerm(term.predicate, binding, bnodeMap);
    const o = resolveConstructTerm(term.object, binding, bnodeMap);
    if (!s || !p || !o || !isTemplateTriple(s, p, o)) {
      return null;
    }
    return DataFactory.quad(
      s as RdfQuadSubject,
      p as RdfQuadPredicate,
      o as RdfQuadObject,
    );
  }
  return sparqlTermToRdfTerm(term);
}
