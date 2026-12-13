import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStore } from "@/store/memory-store.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";

const XSD = "http://www.w3.org/2001/XMLSchema#";
const engine = new WazooSparqlEngine({ store: new MemoryStore() });

// Comunica can omit the minus sign when displaying zero. Assert the lexical form directly.
const cases = [
  ["0e0 * -1", "-0", "double"],
  ["1 / (0e0 * -1)", "-INF", "double"],
  ["1 / FLOOR(-0e0)", "-INF", "double"],
  ["1 / -(0e0)", "-INF", "double"],
  ['0 / "-INF"^^xsd:double', "-0", "double"],
  ["1 / -0e0", "-INF", "double"],
  ["1 / (0e0 * 1)", "INF", "double"],
  ['"0"^^xsd:float * -1', "-0", "float"],
  ['1 / ("0"^^xsd:float * -1)', "-INF", "float"],
  ['xsd:double("-0")', "-0.0E0", "double"],
] as const;

for (const [expression, lexical, datatype] of cases) {
  test(`signed zero - ${expression}`, async () => {
    const result = await engine.execute({
      query: `PREFIX xsd: <${XSD}> SELECT ?value WHERE { BIND(${expression} AS ?value) }`,
    });
    assert.equal(result.kind, "select");
    const value = result.data.results.bindings[0]?.value;
    assert.ok(value?.type === "literal");
    assert.equal(value.value, lexical);
    assert.equal(value.datatype, XSD + datatype);
  });
}
