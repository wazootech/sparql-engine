import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type CanonicalTerm,
  isomorphicMultiset,
  selectRecord,
} from "./compare.ts";
import { parseDataFile } from "./data-file.ts";
import type { W3cTestCase } from "./manifest.ts";
import { type W3cRunReport, W3cRunner } from "./runner.ts";

type Binding = Record<string, CanonicalTerm>;

const one: CanonicalTerm = { termType: "Literal", value: "1" };
const two: CanonicalTerm = { termType: "Literal", value: "2" };
const blank = (value: string): CanonicalTerm => ({
  termType: "BlankNode",
  value,
});

function sameRows(a: Binding[], b: Binding[]): boolean {
  return isomorphicMultiset(a.map(selectRecord), b.map(selectRecord));
}

test("SELECT rows with the same value under different names differ", () => {
  assert.equal(sameRows([{ a: one }], [{ a: one }]), true);
  assert.equal(sameRows([{ a: one }], [{ b: one }]), false);
  assert.equal(sameRows([{ a: one, b: two }], [{ a: two, b: one }]), false);
});

test("SELECT rows with different unbound variables differ", () => {
  assert.equal(sameRows([{ a: one, b: two }], [{ a: one, c: two }]), false);
  assert.equal(sameRows([{ a: one }, {}], [{ a: one }, { b: one }]), false);
});

test("SELECT rows ignore key order and row order", () => {
  assert.equal(
    sameRows(
      [{ a: one, b: two }, { a: two }],
      [{ a: two }, { b: two, a: one }],
    ),
    true,
  );
});

test("SELECT rows compare blank nodes up to consistent renaming", () => {
  const rows: Binding[] = [{ a: blank("x"), b: one }, { b: blank("x") }];
  const renamed: Binding[] = [{ b: blank("n0") }, { a: blank("n0"), b: one }];
  const split: Binding[] = [{ b: blank("n0") }, { a: blank("n1"), b: one }];
  assert.equal(sameRows(rows, renamed), true);
  assert.equal(sameRows(rows, split), false);
});

test("a variable name is not confused with a term value", () => {
  const named = (value: string): CanonicalTerm => ({
    termType: "NamedNode",
    value,
  });
  assert.equal(sameRows([{ a: named("b") }], [{ b: named("a") }]), false);
});

/** runCase runs one query case whose files are the given texts. */
function runCase(
  overrides: Partial<W3cTestCase>,
  files: Record<string, string>,
): Promise<W3cRunReport> {
  const testCase: W3cTestCase = {
    id: "test:case",
    category: "test",
    kind: "query",
    name: "case",
    negativeSyntax: false,
    syntaxOnly: false,
    queryFile: "query.rq",
    dataFiles: [],
    graphData: [],
    resultFile: null,
    ...overrides,
  };
  return new W3cRunner((file) => files[file]).run([testCase]);
}

test("the W3C runner reports a value bound to the wrong variable", async () => {
  // A documented divergence is compared with its result file, so a result
  // that names another variable stands in for a wrong engine.
  const result = (name: string) => `
    @prefix rs: <http://www.w3.org/2001/sw/DataAccess/tests/result-set#> .
    [] a rs:ResultSet ; rs:solution
      [ rs:binding [ rs:variable "${name}" ; rs:value <http://e/1> ] ] .`;
  const run = (name: string) =>
    runCase(
      { id: "bindings:graph", resultFile: "result.ttl" },
      {
        "test/query.rq": "SELECT ?a { VALUES ?a { <http://e/1> } }",
        "test/result.ttl": result(name),
      },
    );
  assert.equal((await run("a")).pass, 1);
  assert.equal((await run("b")).gap, 1);
});

test("the W3C runner reports unreadable data as an error", async () => {
  const report = await runCase(
    { dataFiles: ["data.ttl"] },
    { "test/query.rq": "SELECT * { ?s ?p ?o }", "test/data.ttl": "<broken" },
  );
  assert.equal(report.pass, 0);
  assert.equal(report.error, 1);
});

test("parseDataFile reads RDF/XML and resolves IRIs against the base", () => {
  const rdfXml = `<rdf:RDF xmlns:e="http://e/"
    xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
    <rdf:Description rdf:about="http://e/s"><e:p rdf:resource=""/>
    </rdf:Description></rdf:RDF>`;
  const quads = parseDataFile("data.rdf", rdfXml, "http://base/data.rdf");
  assert.deepEqual(
    quads.map((quad) =>
      [quad.subject, quad.predicate, quad.object].map((term) => term.value),
    ),
    [["http://e/s", "http://e/p", "http://base/data.rdf"]],
  );
  assert.throws(() => parseDataFile("data.rdf", "<broken", "http://base/"));
});
