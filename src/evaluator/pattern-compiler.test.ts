import assert from "node:assert/strict";
import { test } from "node:test";
import type { PatternCompiler } from "@/evaluator/pattern-compiler.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";
import { MemoryStore } from "@/store/memory-store.ts";
import { parseTurtleQuads } from "@/parser/turtle-parser.ts";

/** wildcards matches the whole text, with `*` for anything, and refuses `?`. */
const wildcards: PatternCompiler = (pattern, flags) => {
  if (pattern.includes("?")) throw new Error("? is not supported");
  if (flags !== "") return undefined;
  const [start, end] = pattern.split("*");
  return {
    test: (text) => text.startsWith(start) && text.endsWith(end),
    replace: (text, replacement) => `${replacement}<${text}>`,
  };
};

function createEngine(compilePattern?: PatternCompiler) {
  const store = new MemoryStore(
    parseTurtleQuads('<urn:a> <urn:p> "cat" . <urn:b> <urn:p> "dog" .'),
  );
  return new WazooSparqlEngine({ store, compilePattern });
}

async function values(engine: WazooSparqlEngine, query: string) {
  const response = await engine.execute({ query });
  assert.equal(response.kind, "select");
  if (response.kind !== "select") return [];
  return response.data.results.bindings.map((row) => row.v?.value);
}

// Every place that evaluates an expression has to use the matcher it was given.
const QUERIES = {
  filter: 'SELECT ?v { ?s <urn:p> ?v FILTER(REGEX(?v, "c*t")) }',
  subquery:
    'SELECT ?v { { SELECT ?v { ?s <urn:p> ?v FILTER(REGEX(?v, "c*t")) } } }',
  exists:
    'SELECT ?v { ?s <urn:p> ?v FILTER EXISTS { ?s <urn:p> ?w FILTER(REGEX(?w, "c*t")) } }',
  optional:
    'SELECT ?v { <urn:a> <urn:p> ?w OPTIONAL { ?s <urn:p> ?v FILTER(REGEX(?v, "c*t")) } }',
  having:
    'SELECT ?v { ?s <urn:p> ?v } GROUP BY ?v HAVING(REGEX(SAMPLE(?v), "c*t"))',
  order: 'SELECT ?v { ?s <urn:p> ?v } ORDER BY DESC(REGEX(?v, "c*t")) LIMIT 1',
  named: 'SELECT ?v FROM <urn:g> { ?s <urn:p> ?v FILTER(REGEX(?v, "c*t")) }',
};

for (const [place, query] of Object.entries(QUERIES)) {
  test(`compilePattern is used in ${place}`, async () => {
    const engine = createEngine(wildcards);
    await engine.execute({
      query: 'INSERT DATA { GRAPH <urn:g> { <urn:a> <urn:p> "cat" } }',
    });
    assert.deepEqual(await values(engine, query), ["cat"]);
  });
}

test("compilePattern is used for REPLACE", async () => {
  const query = 'SELECT ?v { BIND(REPLACE("cat", "c*t", "x") AS ?v) }';
  assert.deepEqual(await values(createEngine(wildcards), query), ["x<cat>"]);
});

test("compilePattern is used in updates", async () => {
  const engine = createEngine(wildcards);
  await engine.execute({
    query: 'DELETE { ?s ?p ?v } WHERE { ?s ?p ?v FILTER(REGEX(?v, "c*t")) }',
  });
  assert.deepEqual(await values(engine, "SELECT ?v { ?s ?p ?v }"), ["dog"]);
});

test("a compiler that returns undefined makes an evaluation error", async () => {
  const query =
    'SELECT ?v { BIND(COALESCE(REGEX("a", "a", "i"), REPLACE("a", "a", "b", "i"), "error") AS ?v) }';
  assert.deepEqual(await values(createEngine(wildcards), query), ["error"]);
});

test("a compiler that throws fails the query and the update", async () => {
  const engine = createEngine(wildcards);
  const where = '{ ?s ?p ?v FILTER(REGEX(?v, "c?t")) }';
  const message = { message: "? is not supported" };
  await assert.rejects(
    engine.execute({ query: `SELECT ?v ${where}` }),
    message,
  );
  const query = `DELETE { ?s ?p ?v } WHERE ${where}`;
  await assert.rejects(engine.execute({ query }), message);
  assert.equal((await values(engine, "SELECT ?v { ?s ?p ?v }")).length, 2);
});

test("patterns are JavaScript regular expressions by default", async () => {
  const query = `SELECT ?v { VALUES (?text ?pattern ?flags) {
      ("banana" "(a)(?=n)" "") ("Banana" "b" "i") ("a" "(" "") ("a" "a" "x") ("a" "a" "g")
    } BIND(COALESCE(REPLACE(?text, ?pattern, "[$&$1]", ?flags), "error") AS ?v) }`;
  assert.deepEqual(await values(createEngine(), query), [
    "b[aa]n[aa]na",
    "[B$1]anana",
    "error",
    "error",
    "error",
  ]);
});

test("custom functions work in updates too", async () => {
  const store = new MemoryStore(parseTurtleQuads('<urn:a> <urn:p> "cat" .'));
  const engine = new WazooSparqlEngine({
    store,
    functions: { "urn:same": ([term]) => term },
  });
  await engine.execute({
    query:
      "INSERT { ?s <urn:q> ?w } WHERE { ?s <urn:p> ?v BIND(<urn:same>(?v) AS ?w) }",
  });
  const query = "SELECT ?v { ?s <urn:q> ?v }";
  assert.deepEqual(await values(engine, query), ["cat"]);
});
