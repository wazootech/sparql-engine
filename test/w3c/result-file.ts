import type * as rdfjs from "@rdfjs/types";
import { xmlTermToSparqlValue } from "@/serialize/xml-results-test-helpers.ts";
import { canonicalizeRdfTerm, canonicalizeSparqlValue } from "@/term/mod.ts";
import type { CanonicalTerm } from "./compare.ts";
import { parseDataFile } from "./data-file.ts";
import { parseResultXml, type XmlNode } from "./result-xml.ts";
import { srjValueToCanonical } from "./sparql12-gap-canonical.ts";

/** ResultRow is one SELECT solution: a term for each bound variable. */
export type ResultRow = Record<string, CanonicalTerm>;

/** W3cResult is a result file's content, or an engine result in that shape. */
export type W3cResult =
  | { kind: "select"; variables: string[]; rows: ResultRow[] }
  | { kind: "ask"; value: boolean }
  | { kind: "graph"; quads: CanonicalTerm[][] };

/** quadRecords turns quads into records of subject, predicate, object, graph. */
export function quadRecords(quads: rdfjs.Quad[]): CanonicalTerm[][] {
  return quads.map((quad) =>
    [quad.subject, quad.predicate, quad.object, quad.graph].map((term) =>
      canonicalizeRdfTerm(term),
    ),
  );
}

function parseJsonResult(text: string): W3cResult {
  const json = JSON.parse(text) as {
    head?: { vars?: string[] };
    boolean?: unknown;
    results?: { bindings?: Record<string, unknown>[] };
  };
  if (typeof json.boolean === "boolean" && json.results === undefined) {
    return { kind: "ask", value: json.boolean };
  }
  const variables = json.head?.vars;
  const bindings = json.results?.bindings;
  if (
    json.boolean !== undefined ||
    !Array.isArray(variables) ||
    !Array.isArray(bindings)
  ) {
    throw new Error(
      "JSON result has not exactly one of a boolean, or vars and bindings",
    );
  }
  const rows = bindings.map((binding) =>
    Object.fromEntries(
      Object.entries(binding).map(([name, value]) => [
        name,
        srjValueToCanonical(value),
      ]),
    ),
  );
  return { kind: "select", variables, rows };
}

function childrenNamed(node: XmlNode, name: string): XmlNode[] {
  for (const child of node.children) {
    if (child.name !== name) {
      throw new Error(`Expected <${name}> in <${node.name}>: <${child.name}>`);
    }
  }
  return node.children;
}

function nameAttribute(node: XmlNode): string {
  const name = node.attrs.name;
  if (!name) throw new Error(`<${node.name}> has no name`);
  return name;
}

function parseXmlRow(result: XmlNode): ResultRow {
  const row: ResultRow = {};
  for (const binding of childrenNamed(result, "binding")) {
    if (binding.children.length !== 1) {
      throw new Error("<binding> must hold exactly one term");
    }
    const name = nameAttribute(binding);
    if (Object.hasOwn(row, name)) {
      throw new Error(`<result> binds ${name} twice`);
    }
    row[name] = canonicalizeSparqlValue(
      xmlTermToSparqlValue(binding.children[0]),
    );
  }
  return row;
}

function parseXmlResult(text: string): W3cResult {
  const root = parseResultXml(text);
  const child = (name: string): XmlNode | undefined =>
    root.children.find((node) => node.name === name);
  const names = root.children.map((node) => node.name).join(" ");
  if (root.name !== "sparql" || !/^head (?:boolean|results)$/.test(names)) {
    throw new Error(
      `Expected <sparql> to hold a head and one result: ${names}`,
    );
  }
  const boolean = child("boolean")?.text.trim();
  if (boolean === "true" || boolean === "false") {
    return { kind: "ask", value: boolean === "true" };
  }
  const head = child("head");
  const results = child("results");
  if (!head || !results) {
    throw new Error(`<boolean> must be true or false: ${boolean}`);
  }
  return {
    kind: "select",
    variables: head.children
      .filter((node) => node.name === "variable")
      .map(nameAttribute),
    rows: childrenNamed(results, "result").map(parseXmlRow),
  };
}

/**
 * parseResultFile parses one W3C result file by its extension, and throws if
 * it can't.
 */
export function parseResultFile(
  file: string,
  text: string,
  baseIRI: string,
): W3cResult {
  if (file.endsWith(".srj")) return parseJsonResult(text);
  if (file.endsWith(".srx")) return parseXmlResult(text);
  if (/\.(ttl|trig|nt|nq)$/.test(file)) {
    return {
      kind: "graph",
      quads: quadRecords(parseDataFile(file, text, baseIRI)),
    };
  }
  throw new Error(`Unsupported result file: ${file}`);
}
