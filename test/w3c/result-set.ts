import type * as rdfjs from "@rdfjs/types";
import { Parser as N3Parser } from "n3";
import {
  bindingRowsOf,
  parseXml,
  xmlTermToSparqlValue,
} from "@/serialize/xml-results-test-helpers.ts";
import { MemoryStore } from "@/store/memory-store.ts";
import { canonicalizeRdfTerm, DataFactory } from "@/term/mod.ts";
import { canonicalizeWazooSelectValue } from "../parity/parity-canonical.ts";
import type { CanonicalTerm } from "./compare.ts";

/**
 * W3C result-set vocabulary (rs:ResultSet / rs:solution / rs:binding /
 * rs:variable / rs:value), the Turtle form of a SELECT result.
 */
const RS = "http://www.w3.org/2001/sw/DataAccess/tests/result-set#";
/** RS_RESULT_SET is the class of a Turtle result set. */
export const RS_RESULT_SET = RS + "ResultSet";
const RDF_TYPE = "http://www.w3.org/1999/02/22-rdf-syntax-ns#type";

/**
 * parseResultSet reads the W3C reference result of a SELECT query, a `.srx` or
 * an rs:ResultSet Turtle file. Each record maps variable name -> canonical
 * term; `.srx` rows keep the order of the file.
 */
export function parseResultSet(
  file: string,
  text: string,
  baseIRI: string,
): Record<string, CanonicalTerm>[] {
  return file.endsWith(".srx")
    ? parseXmlResultSet(text)
    : parseTurtleResultSet(file, text, baseIRI);
}

function parseXmlResultSet(text: string): Record<string, CanonicalTerm>[] {
  return bindingRowsOf(parseXml(text)).map((row) => {
    const record: Record<string, CanonicalTerm> = {};
    for (const name of Object.keys(row)) {
      record[name] = canonicalizeWazooSelectValue(
        xmlTermToSparqlValue(row[name]),
      );
    }
    return record;
  });
}

function parseTurtleResultSet(
  file: string,
  text: string,
  baseIRI: string,
): Record<string, CanonicalTerm>[] {
  const store = new MemoryStore();
  for (const quad of new N3Parser({ baseIRI }).parse(text)) {
    store.addQuad(quad);
  }
  const objects = (subject: rdfjs.Term, name: string): rdfjs.Term[] =>
    store
      .getQuads(subject, DataFactory.namedNode(RS + name), null, null)
      .map((quad: rdfjs.Quad) => quad.object);

  const resultSet = store.getQuads(
    null,
    DataFactory.namedNode(RDF_TYPE),
    DataFactory.namedNode(RS_RESULT_SET),
    null,
  )[0];
  if (!resultSet) {
    throw new Error(`result file is not an rs:ResultSet: ${file}`);
  }
  return objects(resultSet.subject, "solution").map((solution) => {
    const record: Record<string, CanonicalTerm> = {};
    for (const binding of objects(solution, "binding")) {
      const variable = objects(binding, "variable")[0];
      const value = objects(binding, "value")[0];
      if (variable && value) {
        record[variable.value] = canonicalizeRdfTerm(value);
      }
    }
    return record;
  });
}
