import type { SparqlResponse } from "@/sparql-engine-interface.ts";
import { Parser } from "@/parser/mod.ts";
import { MemoryStore } from "@/store/memory-store.ts";
import { canonicalizeSparqlValue, DataFactory } from "@/term/mod.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";
import { isomorphicMultiset, selectRecord } from "./compare.ts";
import { isInOrder, type Ordering } from "./result-order.ts";
import { parseDataFile } from "./data-file.ts";
import type { W3cTestCase } from "./manifest.ts";
import { parseResultFile, quadRecords, type W3cResult } from "./result-file.ts";

// The syntax samples written in this repo use `:` and `ex:` without declaring
// them. The engine's own parser has no such prefixes.
const syntaxParser = new Parser({
  sparqlStar: true,
  prefixes: { "": "http://example.org/", ex: "http://example.org/" },
});

const BASE = "https://w3c.github.io/rdf-tests/sparql/sparql12/";

/**
 * Verdict is one case's outcome. A pass says how it was reached: by comparing
 * results, or only by parsing the query.
 */
export type Verdict =
  | { status: "pass"; how: "compared" | "parsed" | "rejected" }
  | { status: "gap"; detail: string }
  | { status: "error"; detail: string };

/** ReadFixture returns a fixture's text by its path, and throws if it can't. */
export type ReadFixture = (file: string) => string;

function caseIri(testCase: W3cTestCase, file: string): string {
  return `${BASE}${testCase.category}/${file}`;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function loadStore(testCase: W3cTestCase, read: ReadFixture): MemoryStore {
  const store = new MemoryStore();
  const parse = (file: string) =>
    parseDataFile(
      file,
      read(`${testCase.category}/${file}`),
      caseIri(testCase, file),
    );
  for (const file of testCase.dataFiles) {
    for (const quad of parse(file)) store.addQuad(quad);
  }
  for (const { file, graph } of testCase.graphData) {
    const name = DataFactory.namedNode(graph ?? caseIri(testCase, file));
    for (const quad of parse(file)) {
      store.addQuad(quad.subject, quad.predicate, quad.object, name);
    }
  }
  return store;
}

/** queryOrder returns the ORDER BY of the outer SELECT, or an empty list. */
function queryOrder(query: string): Ordering[] {
  const parsed = syntaxParser.parse(query);
  return parsed.type === "query" && parsed.queryType === "SELECT"
    ? (parsed.order ?? [])
    : [];
}

/** checkSyntax parses the query, and never runs it. */
function checkSyntax(testCase: W3cTestCase, query: string): Verdict {
  try {
    syntaxParser.parse(query);
  } catch (error) {
    return testCase.negativeSyntax
      ? { status: "pass", how: "rejected" }
      : { status: "gap", detail: `syntax error: ${message(error)}` };
  }
  return testCase.negativeSyntax
    ? { status: "gap", detail: "expected a syntax error, but it parsed" }
    : { status: "pass", how: "parsed" };
}

/** actualResult puts an engine response, or the updated store, in result shape. */
function actualResult(response: SparqlResponse, store: MemoryStore): W3cResult {
  switch (response.kind) {
    case "select":
      return {
        kind: "select",
        variables: response.data.head.vars,
        rows: response.data.results.bindings.map((binding) =>
          Object.fromEntries(
            Object.entries(binding).map(([name, value]) => [
              name,
              canonicalizeSparqlValue(value),
            ]),
          ),
        ),
      };
    case "ask":
      return { kind: "ask", value: response.data.boolean };
    case "void":
      return {
        kind: "graph",
        quads: quadRecords(store.getQuads(null, null, null, null)),
      };
    default:
      return { kind: "graph", quads: quadRecords(response.data.quads) };
  }
}

/** showOnly lists the records found on one side, without matching blank nodes. */
function showOnly(label: string, side: object[], other: object[]): string {
  const others = new Set(other.map((record) => JSON.stringify(record)));
  const only = side
    .map((record) => JSON.stringify(record))
    .filter((record) => !others.has(record));
  return `\n  only ${label} (of ${side.length}): ${only.join("\n    ")}`;
}

function sortedNames(variables: string[]): string {
  return [...variables].sort().join(" ");
}

/** compareResults describes how two results differ, or returns null if equal. */
export function compareResults(
  actual: W3cResult,
  expected: W3cResult,
  order: Ordering[] = [],
): string | null {
  if (actual.kind === "ask" && expected.kind === "ask") {
    return actual.value === expected.value
      ? null
      : `got ${actual.value}, expected ${expected.value}`;
  }
  if (actual.kind === "graph" && expected.kind === "graph") {
    if (isomorphicMultiset(actual.quads, expected.quads)) return null;
    return (
      "quads differ" +
      showOnly("in the engine", actual.quads, expected.quads) +
      showOnly("in the file", expected.quads, actual.quads)
    );
  }
  if (actual.kind === "select" && expected.kind === "select") {
    const names = sortedNames(actual.variables);
    const expectedNames = sortedNames(expected.variables);
    if (names !== expectedNames) {
      return `variables differ: got ${names}, expected ${expectedNames}`;
    }
    const rows = actual.rows.map(selectRecord);
    const expectedRows = expected.rows.map(selectRecord);
    if (isomorphicMultiset(rows, expectedRows)) {
      if (!isInOrder(expected.rows, expected.variables, order)) {
        return "the rows of the file are not in the order of ORDER BY";
      }
      return isInOrder(actual.rows, actual.variables, order)
        ? null
        : "rows are not in the order of ORDER BY";
    }
    return (
      "rows differ" +
      showOnly("in the engine", rows, expectedRows) +
      showOnly("in the file", expectedRows, rows)
    );
  }
  return `got a ${actual.kind} result, expected ${expected.kind}`;
}

/**
 * runSparql12Case runs one case. Only a syntax test may pass without a result
 * file, and a fixture that can't be read is an error in every kind of test.
 */
export async function runSparql12Case(
  testCase: W3cTestCase,
  read: ReadFixture,
): Promise<Verdict> {
  let query: string;
  let store: MemoryStore;
  let expected: W3cResult;
  try {
    const text = read(`${testCase.category}/${testCase.queryFile}`);
    query = `BASE <${caseIri(testCase, testCase.queryFile)}>\n${text}`;
    const file = testCase.resultFile;
    if (file === null) {
      if (testCase.syntaxOnly) return checkSyntax(testCase, query);
      throw new Error("an evaluation test needs a result file");
    }
    store = loadStore(testCase, read);
    expected = parseResultFile(
      file,
      read(`${testCase.category}/${file}`),
      caseIri(testCase, file),
    );
  } catch (error) {
    return { status: "error", detail: `fixture: ${message(error)}` };
  }
  let response: SparqlResponse;
  try {
    response = await new WazooSparqlEngine({ store }).execute({ query });
  } catch (error) {
    return { status: "error", detail: message(error) };
  }
  const difference = compareResults(
    actualResult(response, store),
    expected,
    queryOrder(query),
  );
  return difference === null
    ? { status: "pass", how: "compared" }
    : { status: "gap", detail: difference };
}
