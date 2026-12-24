import { MemoryStore } from "@/store/memory-store.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";
import { bindValue, emptyEngine } from "@/wazoo-sparql-engine-test-helpers.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

/** storeIris runs an update on an empty store and returns every IRI it wrote. */
async function storeIris(query: string, baseIri?: string): Promise<string[]> {
  const store = new MemoryStore();
  await new WazooSparqlEngine({ store }).execute({ query, baseIri });
  return [...store.match()].flatMap((quad) =>
    [quad.subject, quad.object, quad.graph].map((term) => term.value),
  );
}

test("WazooSparqlEngine - IRI() and an IRI in the query text agree", async () => {
  const engine = emptyEngine();
  for (const [reference, expected] of [
    ["../z", "http://b/z"],
    ["./z", "http://b/x/z"],
    ["//h", "http://h"],
    ["", "http://b/x/y"],
    ["#é", "http://b/x/y#é"],
    ["é/ü", "http://b/x/é/ü"],
    ["http://EX.org", "http://EX.org"],
    ["http://e/a/../b", "http://e/a/../b"],
  ]) {
    for (const spelling of [`IRI("${reference}")`, `<${reference}>`]) {
      const query = `BASE <http://b/x/y> SELECT ?v { BIND(${spelling} AS ?v) }`;
      const value = await bindValue(engine, query, "v");
      assert.deepEqual(value, { type: "uri", value: expected }, spelling);
    }
  }
});

test("WazooSparqlEngine - updates resolve relative IRIs in every position", async () => {
  const insert = "INSERT DATA { GRAPH <../g> { <./s> <urn:p> <//h/o> } }";
  const expected = ["http://b/x/s", "http://h/o", "http://b/g"];
  assert.deepEqual(await storeIris(insert, "http://b/x/y"), expected);
  assert.deepEqual(await storeIris(`BASE <http://b/x/y> ${insert}`), expected);
});

test("WazooSparqlEngine - an escaped prefixed name matches the plain IRI", async () => {
  const store = new MemoryStore();
  const engine = new WazooSparqlEngine({ store });
  const prefix = "PREFIX : <http://e/>";
  await engine.execute({
    query: `${prefix} INSERT DATA {
      <http://e/a~b> :p 1 . GRAPH <http://e/g,1> { :s <http://e/p/q> 2 } }`,
  });
  for (const [pattern, expected] of [
    ["{ :a\\~b :p ?v }", "1"],
    ["{ GRAPH :g\\,1 { :s :p\\/q ?v } }", "2"],
    ["FROM :g\\,1 { ?s (:none|:p\\/q)+ ?v }", "2"],
    ["{ ?s :p ?o BIND(STR(:a\\~b) AS ?v) }", "http://e/a~b"],
  ]) {
    const query = `${prefix} SELECT ?v ${pattern}`;
    const result = await engine.execute({ query });
    assert.ok(result.kind === "select");
    const values = result.data.results.bindings.map((row) => row.v?.value);
    assert.deepEqual(values, [expected], pattern);
  }
});
