import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStore } from "@/store/memory-store.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";
import { bindValue, emptyEngine } from "@/wazoo-sparql-engine-test-helpers.ts";

const PREFIX = "PREFIX : <http://e/>";
const TERM = "<<(:x :y :z)>>";

/** evaluate returns the value of one expression, or null for an error. */
async function evaluate(expression: string, where = "") {
  return await bindValue(
    emptyEngine(),
    `${PREFIX} SELECT ?v { ${where} BIND(${expression} AS ?v) }`,
    "v",
  );
}

test("TRIPLE takes an IRI or blank node, an IRI, and any term", async () => {
  const valid = [
    "TRIPLE(:a, :b, :c)",
    "TRIPLE(BNODE(), :b, :c)",
    "TRIPLE(:a, :b, BNODE())",
    'TRIPLE(:a, :b, "c"@en)',
    `TRIPLE(:a, :b, ${TERM})`,
  ];
  for (const expression of valid) {
    assert.equal((await evaluate(expression))?.type, "triple", expression);
  }
  const invalid = [
    `TRIPLE(${TERM}, :b, :c)`,
    'TRIPLE("a", :b, :c)',
    "TRIPLE(:a, BNODE(), :c)",
    'TRIPLE(:a, "b", :c)',
    `TRIPLE(:a, ${TERM}, :c)`,
    "TRIPLE(?unbound, :b, :c)",
    `TRIPLE(:a, :b, TRIPLE(${TERM}, :b, :c))`,
  ];
  for (const expression of invalid) {
    assert.equal(await evaluate(expression), null, expression);
  }
});

test("a triple term expression follows the same rule as TRIPLE", async () => {
  const where = `BIND(${TERM} AS ?t)`;
  assert.equal((await evaluate("<<(:a :b ?t)>>", where))?.type, "triple");
  assert.equal(await evaluate("<<(?t :b :c)>>", where), null);
  assert.equal(await evaluate("<<(:a ?t :c)>>", where), null);
  assert.equal(await evaluate("<<(:a :b <<(?t :b :c)>>)>>", where), null);
});

const TEMPLATES: [string, number][] = [
  ["?t :b :c", 0],
  [":a :b <<(?t :b :c)>>", 0],
  [":a :b ?t", 1],
  [":a :b <<(:a :b ?t)>>", 1],
];

test("CONSTRUCT leaves out a triple with a triple term subject", async () => {
  for (const [template, count] of TEMPLATES) {
    const response = await emptyEngine().execute({
      query: `${PREFIX} CONSTRUCT { ${template} } { BIND(${TERM} AS ?t) }`,
    });
    assert.equal(response.kind, "construct");
    assert.equal(response.data.quads.length, count, template);
  }
});

test("INSERT leaves out a triple with a triple term subject", async () => {
  for (const [template, count] of TEMPLATES) {
    const store = new MemoryStore();
    await new WazooSparqlEngine({ store }).execute({
      query: `${PREFIX} INSERT { ${template} } WHERE { BIND(${TERM} AS ?t) }`,
    });
    const quads = store.getQuads(null, null, null, null);
    assert.equal(quads.length, count, template);
  }
});
