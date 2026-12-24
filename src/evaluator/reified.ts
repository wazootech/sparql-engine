import type {
  RdfBlankNode,
  RdfQuad,
  RdfQuadObject,
  RdfQuadPredicate,
  RdfQuadSubject,
} from "@/parser/rdf-terms.ts";
import { DataFactory } from "@/term/data-factory.ts";
import type {
  ReifiedQuad,
  Term as SparqlTerm,
  Triple,
} from "@/parser/sparql-parser.ts";

/**
 * RDF_REIFIES is the RDF 1.2 predicate connecting a reifier to the triple
 * term it reifies. Reified-triple data (`<< s p o >>`, annotation syntax
 * `{| ... |}`) is materialized by the in-repo Turtle/TriG parser as
 * `_:r rdf:reifies <<( s p o )>>`,
 * so pattern matching routes through this predicate.
 */
export const RDF_REIFIES = "http://www.w3.org/1999/02/22-rdf-syntax-ns#reifies";

/**
 * reifierCounter mints distinct reifier labels across a process. Labels are
 * opaque (never projected), so uniqueness is all that matters; the `reifier-`
 * prefix is disjoint from the SPARQL parser's `e_`/`g_` blank-node labels
 * and the Turtle parser's `b1`/`b2` blank-node labels.
 */
let reifierCounter = 0;

function freshReifier(): RdfBlankNode {
  return DataFactory.blankNode(`reifier-${reifierCounter++}`);
}

/**
 * expandQuotedTerm expands one RDF 1.2 reified-triple pattern term
 * (`<< s p o >>`) into its reifier, and adds to `out` the `rdf:reifies`
 * statement that binds the reifier to the quoted triple term. Nested reified
 * triples recurse, so `<< << s p o >> q r >>` produces two reifiers chained
 * through their `rdf:reifies` statements. A data triple term (`<<( s p o )>>`,
 * marked `tripleTerm`) passes through unchanged.
 *
 * `reifiers` holds the reifier of each reified triple met so far. The parser
 * repeats one term object where the shorthand repeats one reified triple, as in
 * `<< s p o >> :a 1 ; :b 2`, so every use gets the same reifier.
 */
function expandQuotedTerm(
  term: SparqlTerm,
  reifiers: Map<SparqlTerm, SparqlTerm>,
  out: Triple[],
): SparqlTerm {
  if (term.termType !== "Quad") {
    return term;
  }
  const quad = term as ReifiedQuad;
  if (quad.tripleTerm) {
    return term;
  }
  const known = reifiers.get(term);
  if (known !== undefined) {
    return known;
  }
  const reifier = quad.reifier ?? freshReifier();
  reifiers.set(term, reifier);
  const object = expandInside(quad, reifiers, out);
  out.push({
    subject: reifier,
    predicate: DataFactory.namedNode(RDF_REIFIES),
    object,
  });
  return reifier;
}

/**
 * expandInside is the triple term of a reified triple: its subject and object
 * with every reified triple in them replaced by its reifier.
 */
function expandInside(
  quad: ReifiedQuad,
  reifiers: Map<SparqlTerm, SparqlTerm>,
  out: Triple[],
): RdfQuad {
  const subject = expandQuotedTerm(quad.subject, reifiers, out);
  const object = expandQuotedTerm(quad.object, reifiers, out);
  return DataFactory.quad(
    subject as RdfQuadSubject,
    quad.predicate as RdfQuadPredicate,
    object as RdfQuadObject,
  );
}

/**
 * reifiedObject returns the object of an `rdf:reifies` triple that the parser
 * wrote for a reified triple, or null for any other triple. A `<<( s p o )>>`
 * object is data and needs no expansion.
 */
export function reifiedObject(triple: Triple): ReifiedQuad | null {
  const { object, predicate } = triple;
  if (object.termType !== "Quad" || !("termType" in predicate)) {
    return null;
  }
  const quad = object as ReifiedQuad;
  return isReifiesPattern(predicate, object) && !quad.tripleTerm ? quad : null;
}

/**
 * expandReifiedTriples rewrites a triple-pattern block so reified-triple
 * patterns (`<< s p o >>` in subject or object position) become plain
 * triples that match the RDF 1.2 reifier representation in the store. Each
 * quoted term becomes a reifier (a blank node the BGP treats as an internal
 * variable, or the bound reifier of `<< s p o ~ r >>`) joined to its quoted
 * triple term via `rdf:reifies`.
 *
 * A triple that is already an `rdf:reifies` statement with a triple-term
 * object — the standalone reified-triple pattern `<< s p o >>` /
 * `<< s p o ~ r >>`, an annotated triple, or an explicit
 * `?r rdf:reifies <<( s p o )>>` — keeps that object, which the join
 * decomposes. Reified triples inside the object still become their reifiers.
 *
 * Prior art: materializing statement-level metadata as reifier resources
 * connected by `rdf:reifies` — instead of storing quoted triples as
 * first-class terms — is the RDF 1.2 reification representation, with the
 * alternative RDF-star/triple-term model formalized by Hartig.
 * @see {@link https://ceur-ws.org/Vol-1912/paper12.pdf Hartig, "Foundations of RDF* and SPARQL*," AMW 2017, CEUR-WS Vol-1912}
 * @see {@link https://www.w3.org/TR/rdf12-concepts/ "RDF 1.2 Concepts and Abstract Data Model," W3C Candidate Recommendation, 2026}
 */
export function expandReifiedTriples(triples: Triple[]): Triple[] {
  const expanded: Triple[] = [];
  const reifiers = new Map<SparqlTerm, SparqlTerm>();
  for (const triple of triples) {
    // A predicate is never a quoted triple (property paths are not terms),
    // so it passes through unchanged.
    const predicate = triple.predicate;
    const subject = expandQuotedTerm(triple.subject, reifiers, expanded);
    const quad = reifiedObject(triple);
    const object =
      quad === null
        ? expandQuotedTerm(triple.object, reifiers, expanded)
        : expandInside(quad, reifiers, expanded);
    expanded.push({ subject, predicate, object });
  }
  return expanded;
}

/**
 * isReifiesPattern reports whether a triple pattern is the `rdf:reifies`
 * decomposition form — a `rdf:reifies` predicate with a quoted-triple-term
 * object — which the join must decompose from the store's reifier quads.
 */
export function isReifiesPattern(
  predicate: SparqlTerm,
  object: SparqlTerm,
): boolean {
  return (
    predicate.termType === "NamedNode" &&
    predicate.value === RDF_REIFIES &&
    object.termType === "Quad"
  );
}
