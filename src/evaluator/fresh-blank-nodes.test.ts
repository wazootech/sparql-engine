import { MemoryStore } from "@/store/memory-store.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { runProcess, scriptCommand } from "../../test/run-process.ts";

const PEOPLE = "SELECT DISTINCT ?s WHERE { ?s <urn:name> ?name }";

/** countPeople counts the distinct subjects that have a name. */
async function countPeople(store: MemoryStore): Promise<number> {
  const result = await new WazooSparqlEngine({ store }).execute({
    query: PEOPLE,
  });
  assert.ok(result.kind === "select");
  return result.data.results.bindings.length;
}

const updates: Array<[string, (name: string) => string]> = [
  ["INSERT DATA", (name) => `INSERT DATA { _:x <urn:name> "${name}" }`],
  [
    "an INSERT template",
    (name) => `INSERT { [] <urn:name> "${name}" } WHERE {}`,
  ],
  [
    "BNODE()",
    (name) =>
      `INSERT { ?b <urn:name> "${name}" } WHERE { BIND(BNODE() AS ?b) }`,
  ],
  [
    "a bound BNODE(label)",
    (name) =>
      `INSERT { ?b <urn:name> "${name}" } WHERE { BIND(BNODE("x") AS ?b) }`,
  ],
  [
    "a projected BNODE(label)",
    (name) =>
      `INSERT { ?b <urn:name> "${name}" } WHERE { SELECT (BNODE("x") AS ?b) {} }`,
  ],
];

for (const [form, update] of updates) {
  test(`${form} makes a new node in every engine that writes to one store`, async () => {
    const store = new MemoryStore();
    for (const name of ["Ann", "Bob"]) {
      await new WazooSparqlEngine({ store }).execute({ query: update(name) });
    }
    assert.equal(await countPeople(store), 2);
  });
}

test("a bound BNODE(label) is one node per solution", async () => {
  const engine = new WazooSparqlEngine({ store: new MemoryStore() });
  await engine.execute({
    query: "INSERT DATA { <urn:a> <urn:p> 1 . <urn:b> <urn:p> 2 }",
  });
  const result = await engine.execute({
    query:
      'SELECT ?a ?b WHERE { ?s <urn:p> ?o BIND(BNODE("x") AS ?a) ' +
      'FILTER(isBlank(?a)) BIND(BNODE("x") AS ?b) BIND(BNODE("y") AS ?c) }',
  });
  assert.ok(result.kind === "select");
  const rows = result.data.results.bindings;
  assert.equal(rows.length, 2);
  for (const row of rows) assert.equal(row.a?.value, row.b?.value);
  assert.notEqual(rows[0]!.a?.value, rows[1]!.a?.value);
});

test("LOAD makes new nodes in every engine that writes to one store", async () => {
  const store = new MemoryStore();
  for (const name of ["Ann", "Bob"]) {
    const engine = new WazooSparqlEngine({
      store,
      readTextFile: () => Promise.resolve(`_:x <urn:name> "${name}" .`),
    });
    await engine.execute({ query: "LOAD <file:///people.ttl>" });
  }
  assert.equal(await countPeople(store), 2);
});

test("CONSTRUCT does not reuse the label of a stored blank node", async () => {
  const store = new MemoryStore();
  const engine = new WazooSparqlEngine({ store });
  const query =
    "CONSTRUCT { [] <urn:name> ?name } WHERE { ?s <urn:name> ?name }";
  await engine.execute({ query: 'INSERT DATA { [] <urn:name> "Ann" }' });
  const labels = new Set<string>();
  for (let run = 0; run < 2; run++) {
    const result = await new WazooSparqlEngine({ store }).execute({ query });
    assert.ok(result.kind === "construct");
    for (const quad of result.data.quads) labels.add(quad.subject.value);
  }
  for (const quad of store.getQuads(null, null, null, null))
    labels.add(quad.subject.value);
  assert.equal(labels.size, 3);
});

test("two processes never mint the same label", async () => {
  const script = fileURLToPath(
    new URL("../../test/print-blank-node.ts", import.meta.url),
  );
  const labels = new Set<string>();
  for (let run = 0; run < 2; run++) {
    const [program, ...args] = scriptCommand(script);
    const { code, stdout } = await runProcess(program!, args);
    assert.equal(code, 0);
    assert.match(stdout.trim(), /^b[0-9a-f]{20}_1$/);
    labels.add(stdout.trim());
  }
  assert.equal(labels.size, 2);
});
