import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { Store as OxigraphStore, type Quad as OxigraphQuad } from "oxigraph";
import { parseTurtleQuads } from "@/parser/mod.ts";
import type { RdfQuad } from "@/parser/rdf-terms.ts";
import { MemoryStore } from "@/store/memory-store.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";
import { namedStatement, statement } from "./reified-triples-arbitrary.ts";
import { isomorphicMultiset } from "./w3c/compare.ts";
import { quadRecords } from "./w3c/result-file.ts";

const PREFIXES =
  "PREFIX : <http://e/> PREFIX rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> ";

async function run(store: MemoryStore, request: string) {
  return await new WazooSparqlEngine({ store }).execute({
    query: PREFIXES + request,
  });
}

function contents(store: MemoryStore): RdfQuad[] {
  return store.getQuads(null, null, null, null);
}

function assertSame(actual: RdfQuad[], expected: string, note: string): void {
  // A store drops the triples that the text says twice.
  const store = new MemoryStore(
    parseTurtleQuads(`${PREFIXES} ${expected.replace(/\.$/, "")} .`),
  );
  const [left, right] = [actual, contents(store)];
  assert.ok(
    isomorphicMultiset(quadRecords(left), quadRecords(right)),
    `${note}: got ${JSON.stringify(quadRecords(left))}`,
  );
}

/** assertMeans checks that every place that takes the syntax reads it alike. */
async function assertMeans(syntax: string, expected: string): Promise<void> {
  const store = new MemoryStore();
  await run(store, `INSERT DATA { ${syntax} }`);
  assertSame(contents(store), expected, `INSERT DATA { ${syntax} }`);
  const filled = new MemoryStore();
  await run(filled, `INSERT { ${syntax} } WHERE {}`);
  assertSame(contents(filled), expected, `INSERT { ${syntax} }`);
  const built = await run(store, `CONSTRUCT { ${syntax} } WHERE {}`);
  assert.ok(built.kind === "construct");
  assertSame(built.data.quads, expected, `CONSTRUCT { ${syntax} }`);
  for (const pattern of [syntax, `FILTER EXISTS { ${syntax} }`]) {
    const found = await run(store, `ASK { ${pattern} }`);
    assert.ok(found.kind === "ask" && found.data.boolean, `ASK { ${pattern} }`);
  }
}

// The syntax, and what SPARQL 1.2 section 4.3 says it is short for.
const EXPANSIONS = [
  [
    "<< << :x :y :z ~ :r >> :q :w ~ :r2 >> .",
    ":r rdf:reifies <<( :x :y :z )>> . :r2 rdf:reifies <<( :r :q :w )>>",
  ],
  [
    "<< :x :y << :s :p :o ~ :r >> ~ :r2 >> .",
    ":r rdf:reifies <<( :s :p :o )>> . :r2 rdf:reifies <<( :x :y :r )>>",
  ],
  [
    "<< :s :p :o ~ :r >> :b :c ~ :q {| :d :e |}",
    ":r rdf:reifies <<( :s :p :o )>> ; :b :c . :q rdf:reifies <<( :r :b :c )>> ; :d :e",
  ],
  [
    "<< :s :p :o >> :b :c ~ :q",
    "_:n rdf:reifies <<( :s :p :o )>> ; :b :c . :q rdf:reifies <<( _:n :b :c )>>",
  ],
  [
    "<< :s :p :o >> :b :c ; :d :e , :f",
    "_:n rdf:reifies <<( :s :p :o )>> ; :b :c ; :d :e , :f",
  ],
  [
    ":x :y << << :s :p :o >> :b :c >> {| :d :e |}",
    "_:n rdf:reifies <<( :s :p :o )>> . _:m rdf:reifies <<( _:n :b :c )>> . :x :y _:m . _:a rdf:reifies <<( :x :y _:m )>> ; :d :e",
  ],
  [
    ":s :p :o {| :a :b |} {| :c :d |}",
    ":s :p :o . _:n rdf:reifies <<( :s :p :o )>> ; :a :b . _:m rdf:reifies <<( :s :p :o )>> ; :c :d",
  ],
  [
    ":s :p :o ~ {| :a :b |} ~ ~ :r",
    ":s :p :o . _:n rdf:reifies <<( :s :p :o )>> ; :a :b . _:m rdf:reifies <<( :s :p :o )>> . :r rdf:reifies <<( :s :p :o )>>",
  ],
  [
    ":x :y :z ~ :r {| :b :c |} ~ :r2 {| :d :e |}",
    ":x :y :z . :r rdf:reifies <<( :x :y :z )>> ; :b :c . :r2 rdf:reifies <<( :x :y :z )>> ; :d :e",
  ],
  [
    ":x :y :z ~ :r {| :b :c ~ :q {| :d :e |} |}",
    ":x :y :z . :r rdf:reifies <<( :x :y :z )>> ; :b :c . :q rdf:reifies <<( :r :b :c )>> ; :d :e",
  ],
  [
    ":x :y :z {| :b [ :c :d {| :e :f |} ] |}",
    ":x :y :z . _:n rdf:reifies <<( :x :y :z )>> ; :b _:o . _:o :c :d . _:m rdf:reifies <<( _:o :c :d )>> ; :e :f",
  ],
] as const;

for (const [syntax, expected] of EXPANSIONS) {
  test(`a reified triple becomes its reifier: ${syntax}`, async () => {
    await assertMeans(syntax, expected);
  });
}

/** oxigraphOf loads quads in Oxigraph. */
function oxigraphOf(quads: RdfQuad[]): OxigraphStore {
  return new OxigraphStore(quads as unknown as OxigraphQuad[]);
}

test("random statements mean what they mean in Turtle and Oxigraph", async () => {
  await fc.assert(
    fc.asyncProperty(statement, async (syntax) => {
      await assertMeans(syntax, syntax);
      const oxigraph = new OxigraphStore();
      oxigraph.update(`${PREFIXES} INSERT DATA { ${syntax} }`);
      assertSame(oxigraph.match() as unknown as RdfQuad[], syntax, "Oxigraph");
    }),
    { numRuns: 300, seed: 416 },
  );
});

test("random patterns match what they match in Oxigraph", async () => {
  await fc.assert(
    fc.asyncProperty(statement, statement, fc.nat(), async (a, b, index) => {
      // One missing triple makes many of the patterns fail.
      const quads = parseTurtleQuads(`${PREFIXES} ${a} . ${b} .`);
      quads.splice(index % quads.length, 1);
      const found = await run(new MemoryStore(quads), `ASK { ${a} }`);
      assert.ok(found.kind === "ask");
      const expected = oxigraphOf(quads).query(`${PREFIXES} ASK { ${a} }`);
      assert.equal(found.data.boolean, expected);
    }),
    { numRuns: 300, seed: 416 },
  );
});

test("random EXISTS patterns match on a store with only match()", async () => {
  let trueRows = 0;
  await fc.assert(
    fc.asyncProperty(statement, statement, fc.nat(), async (a, b, index) => {
      const quads = parseTurtleQuads(`${PREFIXES} ${a} . ${b} .`);
      // Every other run keeps all triples, so both answers occur.
      if (index % 2 === 0) quads.splice(index % quads.length, 1);
      const inner = new MemoryStore(quads);
      const external = {
        match: (...terms: Parameters<MemoryStore["match"]>) =>
          inner.match(...terms),
      } as unknown as MemoryStore;
      const oxigraph = oxigraphOf(quads);
      const open = a.replaceAll(":a", "?v");
      for (const query of [
        `SELECT * { VALUES ?v { :a :b :c :d } FILTER EXISTS { ${open} } }`,
        `SELECT * { VALUES ?v { :a :b :c :d } FILTER NOT EXISTS { ${a} } }`,
      ]) {
        const expected = oxigraph.query(PREFIXES + query) as unknown[];
        trueRows += expected.length;
        for (const store of [inner, external]) {
          const found = await run(store, query);
          assert.ok(found.kind === "select");
          assert.equal(
            found.data.results.bindings.length,
            expected.length,
            `${store === inner ? "MemoryStore" : "only match()"}: ${query}`,
          );
        }
      }
    }),
    { numRuns: 300, seed: 416 },
  );
  assert.ok(trueRows > 0);
});

test("random DELETE templates remove what Oxigraph removes", async () => {
  await fc.assert(
    fc.asyncProperty(namedStatement, namedStatement, async (a, b) => {
      const quads = parseTurtleQuads(`${PREFIXES} ${a} . ${b} .`);
      for (const request of [
        `DELETE DATA { ${a} }`,
        `DELETE { ${a} } WHERE {}`,
      ]) {
        const store = new MemoryStore(quads);
        await run(store, request);
        const oxigraph = oxigraphOf(quads);
        oxigraph.update(PREFIXES + request);
        assert.ok(
          isomorphicMultiset(
            quadRecords(contents(store)),
            quadRecords(oxigraph.match() as unknown as RdfQuad[]),
          ),
          request,
        );
      }
    }),
    { numRuns: 150, seed: 416 },
  );
});

test("two blocks match as in the example of SPARQL 1.2 section 4.3.2", async () => {
  const block = (authority: string, date: string) =>
    `{| :statedBy ${authority} ; :recorded "${date}" |}`;
  const store = new MemoryStore(
    parseTurtleQuads(
      `${PREFIXES} :p :name "Alice" ${block(":x", "2021-02-01")} ${block(":y", "2021-07-07")} .`,
    ),
  );
  const found = await run(
    store,
    `SELECT ?person ?authority1 ?authority2 { ?person :name "Alice" ${block("?authority1", "2021-02-01")} ${block("?authority2", "2021-07-07")} }`,
  );
  assert.ok(found.kind === "select");
  assert.deepEqual(
    found.data.results.bindings.map((row) =>
      [row.person, row.authority1, row.authority2].map((term) => term?.value),
    ),
    [["http://e/p", "http://e/x", "http://e/y"]],
  );
});

test("a pattern uses one reifier for one reified triple", async () => {
  const store = new MemoryStore();
  await run(
    store,
    "INSERT DATA { << :s :p :o ~ :r >> :b :c . << :s :p :o ~ :r2 >> :d :e }",
  );
  const found = await run(store, "ASK { << :s :p :o >> :b :c ; :d :e }");
  assert.ok(found.kind === "ask" && !found.data.boolean);
});

test("DELETE removes what the same syntax with named reifiers inserted", async () => {
  for (const [syntax] of EXPANSIONS.slice(0, 3)) {
    for (const request of [
      `DELETE DATA { ${syntax} }`,
      `DELETE { ${syntax} } WHERE {}`,
      `DELETE WHERE { ${syntax} }`,
    ]) {
      const store = new MemoryStore();
      await run(store, `INSERT DATA { :k :b :c . ${syntax} }`);
      await run(store, request);
      assertSame(contents(store), ":k :b :c", request);
    }
  }
});

test("an unnamed reifier in a DELETE template does not match every subject", async () => {
  const data = "<< :s :p :o ~ :r >> :b :c . :k :b :c";
  for (const template of [
    "<< :s :p :o >> :b :c",
    "<< :s :p :o ~ _:any >> :b :c",
    "<< << :s :p :o >> :p :o ~ :r >> :b :c",
    ":k :b << :s :p :o >>",
    ":k :b :c {| :b :c |}",
  ]) {
    const store = new MemoryStore();
    await run(store, `INSERT DATA { ${data} }`);
    await run(store, `DELETE { ${template} } WHERE {}`);
    const left = template.startsWith(":k :b :c")
      ? "<< :s :p :o ~ :r >> :b :c"
      : data;
    assertSame(contents(store), left, template);
  }
});
