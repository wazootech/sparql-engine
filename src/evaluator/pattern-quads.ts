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
import { simplePredicate } from "@/quad-store.ts";
import { sparqlTermToRdfTerm } from "@/term/mod.ts";
import { expandReifiedTriples } from "@/evaluator/reified.ts";
import { templateTriples } from "@/evaluator/update-template.ts";
import { DataFactory } from "@/term/data-factory.ts";
import { freshBlankNode } from "@/term/fresh-blank-node.ts";

const { quad, blankNode, defaultGraph } = DataFactory;

/**
 * patternQuads converts a BGP or named-graph quad template into RDF/JS
 * quads. bnodeMap mints fresh blank nodes for INSERT DATA templates; when
 * null, blank node labels are kept as written (DELETE DATA, where the
 * parser already rejects blank nodes).
 */
export function patternQuads(
  pattern: Pattern,
  bnodeMap: Map<string, RdfBlankNode> | null,
): RdfQuad[] {
  const rawTriples: Triple[] = templateTriples(pattern);
  const triples: Triple[] = expandReifiedTriples(rawTriples);
  if (pattern.type === "graph") {
    const graph = convertTerm(pattern.name, bnodeMap);
    return triples.map((item) => convertTriple(item, graph, bnodeMap));
  }
  return triples.map((item) => convertTriple(item, defaultGraph(), bnodeMap));
}

/**
 * convertTriple converts one template triple into an RDF/JS quad.
 */
function convertTriple(
  triple: Triple,
  graph: RdfTerm,
  bnodeMap: Map<string, RdfBlankNode> | null,
): RdfQuad {
  return quad(
    convertTerm(triple.subject, bnodeMap) as RdfQuadSubject,
    convertTerm(
      simplePredicate(triple.predicate),
      bnodeMap,
    ) as RdfQuadPredicate,
    convertTerm(triple.object, bnodeMap) as RdfQuadObject,
    graph as RdfQuadGraph,
  );
}

/**
 * convertTerm maps a constant template term to an RDF/JS term. Update
 * templates cannot contain variables; anything else is a parse error
 * upstream.
 */
export function convertTerm(
  term: SparqlTerm,
  bnodeMap: Map<string, RdfBlankNode> | null,
): RdfTerm {
  if (term.termType === "BlankNode") {
    if (bnodeMap === null) {
      return blankNode(term.value);
    }
    const existing = bnodeMap.get(term.value);
    if (existing !== undefined) {
      return existing;
    }
    const fresh = freshBlankNode();
    bnodeMap.set(term.value, fresh);
    return fresh;
  }
  if (term.termType === "Quad") {
    return quad(
      convertTerm(term.subject, bnodeMap) as RdfQuadSubject,
      convertTerm(term.predicate, bnodeMap) as RdfQuadPredicate,
      convertTerm(term.object, bnodeMap) as RdfQuadObject,
    );
  }
  // Constants resolve through the shared term conversion; only the blank
  // node handling is update-specific (fresh labels per execution).
  return sparqlTermToRdfTerm(term);
}
