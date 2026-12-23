import type {
  RdfBlankNode,
  RdfQuad,
  RdfQuadGraph,
  RdfQuadObject,
  RdfQuadPredicate,
  RdfQuadSubject,
  RdfTerm,
} from "@/parser/rdf-terms.ts";
import { DataFactory } from "@/term/data-factory.ts";
import { freshBlankNode } from "@/term/fresh-blank-node.ts";

const { quad } = DataFactory;

/**
 * remapLoadBlankNodes rewrites one parsed quad so every blank node
 * carries a fresh label minted from the evaluator's monotonic counter.
 * Subject, object, and graph positions are remapped — including blank
 * nodes nested inside triple-term (Quad) objects — with a per-LOAD map
 * keeping one document's repeated label identical to itself.
 */
export function remapLoadBlankNodes(
  parsed: RdfQuad,
  bnodeMap: Map<string, RdfBlankNode>,
): RdfQuad {
  const map = (term: RdfTerm): RdfTerm => {
    if (term.termType === "BlankNode") {
      const existing = bnodeMap.get(term.value);
      if (existing !== undefined) return existing;
      const fresh = freshBlankNode();
      bnodeMap.set(term.value, fresh);
      return fresh;
    }
    if (term.termType === "Quad") {
      return quad(
        map(term.subject) as RdfQuadSubject,
        map(term.predicate) as RdfQuadPredicate,
        map(term.object) as RdfQuadObject,
      );
    }
    return term;
  };
  return quad(
    map(parsed.subject) as RdfQuadSubject,
    map(parsed.predicate) as RdfQuadPredicate,
    map(parsed.object) as RdfQuadObject,
    map(parsed.graph) as RdfQuadGraph,
  );
}
