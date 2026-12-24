import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { parseTurtleQuads } from "@/parser/mod.ts";
import type { RdfQuad } from "@/parser/rdf-terms.ts";
import { MemoryStore } from "@/store/memory-store.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";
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
] as const;

for (const [syntax, expected] of EXPANSIONS) {
  test(`a reified triple becomes its reifier: ${syntax}`, async () => {
    await assertMeans(syntax, expected);
  });
}

const iri = fc.constantFrom(":a", ":b", ":c", ":d");
const { term } = fc.letrec<{ term: string }>((tie) => ({
  term: fc.oneof(
    { maxDepth: 2 },
    iri,
    fc
      .tuple(tie("term"), iri, tie("term"), fc.option(iri))
      .map(
        ([s, p, o, r]) => `<< ${s} ${p} ${o}${r === null ? "" : ` ~ ${r}`} >>`,
      ),
  ),
}));
const annotation = fc.oneof(
  fc.constant(""),
  iri.map((name) => `~ ${name}`),
  fc.tuple(iri, term).map(([p, o]) => `{| ${p} ${o} |}`),
  fc.tuple(iri, iri, term).map(([r, p, o]) => `~ ${r} {| ${p} ${o} |}`),
);
const statement = fc
  .tuple(term, iri, term, annotation)
  .map((parts) => parts.join(" "));

test("random reified triples mean what they mean in Turtle", async () => {
  await fc.assert(
    fc.asyncProperty(statement, async (syntax) => {
      await assertMeans(syntax, syntax);
    }),
    { numRuns: 150, seed: 416 },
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
