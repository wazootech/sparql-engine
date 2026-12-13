import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStore } from "@/store/memory-store.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";

const cases = [
  [
    "stored blank node",
    "SELECT (STR(?object) AS ?str) WHERE { <urn:s> <urn:p> ?object }",
  ],
  ["fresh blank node", "SELECT (STR(BNODE()) AS ?str) WHERE {}"],
] as const;

for (const [name, query] of cases) {
  test(`STR of a ${name} leaves the projection unbound`, async () => {
    const engine = new WazooSparqlEngine({ store: new MemoryStore() });
    await engine.execute({ query: "INSERT DATA { <urn:s> <urn:p> _:b }" });

    const result = await engine.execute({ query });

    assert.ok(result.kind === "select");
    assert.deepEqual(result.data.results.bindings, [{}]);
  });
}
