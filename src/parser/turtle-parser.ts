import type { RdfQuad } from "@/parser/rdf-terms.ts";

import { resetQuadBudget } from "./quad-budget.ts";
import { resetTurtleContext, turtleContext } from "./turtle-context.ts";
import { parseTurtleDocument } from "./turtle-generated.ts";

/** ParseTurtleOptions are the optional settings of one parse. */
export interface ParseTurtleOptions {
  /**
   * The most quads the document may hold. One more, and the parse stops there
   * with a QuadLimitError. No limit by default.
   */
  maxQuads?: number;
}

/**
 * parseTurtleQuads parses Turtle / TriG / N-Triples / N-Quads documents into
 * RDF/JS quads for SPARQL LOAD operations. It is a thin wrapper over the
 * generated parser (`turtle-generated.ts`, from `turtle.jison`), which mirrors
 * the W3C RDF 1.2 TriG grammar — including triple terms (`<<( s p o )>>`),
 * reifiers (`~ r`), and annotation blocks (`{| p o |}`, which emit
 * `reifier rdf:reifies ...` triples per RDF 1.2) — plus N-Quads-style graph
 * labels on top-level statements.
 *
 * Graph labels are preserved: quads from TriG graph blocks or N-Quads
 * statements carry their named graph; unlabeled triples go to the default
 * graph.
 *
 * Labels are unique within the document only: the counter starts again for each
 * parse. To store the quads of several documents together, relabel their blank
 * nodes first, as LOAD does.
 *
 * Parse state lives in the typed `turtleContext` (`turtle-context.ts`), which
 * this function resets before each document; the generated parser reads and
 * writes it through the grammar's semantic actions.
 *
 * @param text    the document text
 * @param baseIri base IRI used to resolve relative IRIs (and the IRI reported
 *                for LOAD); relative IRI resolution follows RFC 3986 §5
 * @param options what else to change, such as a limit on the quads
 * @returns the parsed quads, with graph labels preserved
 */
export function parseTurtleQuads(
  text: string,
  baseIri: string = "",
  options: ParseTurtleOptions = {},
): RdfQuad[] {
  resetQuadBudget(options.maxQuads ?? Infinity, text);
  resetTurtleContext(baseIri, text);
  parseTurtleDocument(text);
  return turtleContext.quads;
}
