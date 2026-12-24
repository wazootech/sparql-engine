import type * as rdfjs from "@rdfjs/types";
import { Parser as N3Parser } from "n3";
import * as oxigraph from "oxigraph";

/**
 * parseDataFile parses one W3C data file, and throws if it can't. N3.js has no
 * RDF/XML parser, so Oxigraph first converts `.rdf` files to N-Quads.
 */
export function parseDataFile(
  file: string,
  text: string,
  baseIRI: string,
): rdfjs.Quad[] {
  if (!file.endsWith(".rdf")) {
    return new N3Parser({ baseIRI }).parse(text);
  }
  const store = new oxigraph.Store();
  store.load(text, { format: "application/rdf+xml", base_iri: baseIRI });
  return new N3Parser().parse(store.dump({ format: "application/n-quads" }));
}
