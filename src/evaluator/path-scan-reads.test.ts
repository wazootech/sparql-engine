import assert from "node:assert/strict";
import { test } from "node:test";
import type { RdfStore } from "@/parser/rdf-terms.ts";
import { MemoryStore } from "@/store/memory-store.ts";
import { DataFactory } from "@/term/mod.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";

const { namedNode, quad } = DataFactory;
const node = (name: string) => namedNode(`urn:${name}`);
const [p, q, g] = ["p", "q", "g"].map(node) as [
  ReturnType<typeof node>,
  ReturnType<typeof node>,
  ReturnType<typeof node>,
];

/** LENGTH is how many links the chain n0, n1, … has. */
const LENGTH = 30;
const chain = Array.from({ length: LENGTH }, (_, i) =>
  quad(node(`n${i}`), p, node(`n${i + 1}`)),
);
const memory = new MemoryStore([
  ...chain,
  quad(node("n3"), q, node("top")),
  // The same names in a named graph, where n1 leads somewhere else.
  quad(node("n1"), p, node("other"), g),
  quad(node("other"), p, node("last"), g),
]);

/** ask runs a query on a store that only streams, and counts its requests. */
async function ask(where: string) {
  let requests = 0;
  const match: RdfStore["match"] = (...terms) => {
    requests++;
    return memory.match(...terms);
  };
  const run = async (store: RdfStore) => {
    const query = `PREFIX : <urn:> SELECT * { ${where} }`;
    const result = await new WazooSparqlEngine({ store }).execute({ query });
    assert.equal(result.kind, "select");
    if (result.kind !== "select") return [];
    return result.data.results.bindings
      .map((row) => String(row.x?.value).slice(4))
      .sort();
  };
  const names = await run({ match } as RdfStore);
  assert.deepEqual(names, await run(memory));
  return { names, requests };
}

const paths: [name: string, where: string, names: string[]][] = [
  ["+ to a known end", "?t :q :top . ?x :p+ ?t", ["n0", "n1", "n2"]],
  ["* to a known end", "?t :q :top . ?x :p* ?t", ["n0", "n1", "n2", "n3"]],
  ["| from a known start", "?t :q :top . ?t (:p|^:p) ?x", ["n2", "n4"]],
  ["/ from a known start", "?t :q :top . ?t :p/:p ?x", ["n5"]],
  ["! from a known start", "?t :q :top . ?t !:q ?x", ["n4"]],
];

for (const [name, where, names] of paths) {
  test(`a path asks a streaming store twice, not once per node: ${name}`, async () => {
    assert.deepEqual(await ask(where), { names, requests: 2 });
  });
}

test("a path in a named graph follows only the edges of that graph", async () => {
  const { names, requests } = await ask(
    "GRAPH :g { ?t :p :other . ?t :p+ ?x }",
  );
  assert.deepEqual(names, ["last", "other"]);
  assert.ok(requests <= 3, `${requests} requests`);
});

test("a path from a fixed term still reads only what it reaches", async () => {
  const { names, requests } = await ask(":n28 :p+ ?x");
  assert.deepEqual(names, ["n29", "n30"]);
  assert.equal(requests, 3);
});
