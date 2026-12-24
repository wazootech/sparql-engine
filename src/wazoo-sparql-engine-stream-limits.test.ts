import type { RdfQuad, RdfStore, RdfTerm } from "@/parser/rdf-terms.ts";
import { SparqlLimitError } from "@/sparql-limit-error.ts";
import { MemoryStore } from "@/store/memory-store.ts";
import { DataFactory } from "@/term/mod.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { test } from "node:test";
import { rejected } from "../test/thrown.ts";

const { literal, namedNode, quad } = DataFactory;
const PREFIX = "PREFIX : <urn:> ";

/** facts gives triples with a text of that length each. */
const facts = (count: number, length: number) =>
  Array.from({ length: count }, (_, i) =>
    quad(
      namedNode(`urn:s${i}`),
      namedNode("urn:p"),
      literal(String(i).padEnd(length, "x")),
    ),
  );

/** streamed gives an engine over a store that is not a MemoryStore. */
function streamed(quads: RdfQuad[], wait = 0) {
  const inner = new MemoryStore(quads);
  const seen = { scans: 0, quads: 0, closed: 0 };
  async function* read(matches: RdfQuad[]) {
    seen.scans++;
    try {
      await new Promise((resolve) => setTimeout(resolve, wait));
      for (const item of matches) {
        seen.quads++;
        yield item;
      }
    } finally {
      seen.closed++;
    }
  }
  const store = {
    match: (...terms: (RdfTerm | null | undefined)[]) =>
      Readable.from(read(inner.getQuads(...terms)), { highWaterMark: 1 }),
  } as unknown as RdfStore;
  return { engine: new WazooSparqlEngine({ store }), seen };
}

/** stopped runs a query that must stop at a limit. */
async function stopped(
  engine: WazooSparqlEngine,
  text: string,
  limits: { maxRows?: number; timeoutMs?: number },
): Promise<SparqlLimitError> {
  const error = await rejected(
    () => engine.execute({ query: PREFIX + text, ...limits }),
    SparqlLimitError,
  );
  // The stream closes after the request has its answer.
  await new Promise((resolve) => setTimeout(resolve, 5));
  return error;
}

test("maxRows - a scan ends where its text reaches the limit", async () => {
  const { engine, seen } = streamed(facts(400, 10_000));
  const text = "SELECT ?s { ?s :p ?t } LIMIT 1";
  const error = await stopped(engine, text, { maxRows: 500 });
  assert.equal(error.kind, "rows");
  assert.ok(seen.quads < 200, `read ${seen.quads} quads`);
  assert.equal(seen.closed, 1);
  await engine.execute({ query: PREFIX + text, maxRows: 100_000 });
});

test("maxRows - text with two bytes for a character counts twice", async () => {
  const quads = facts(60, 10_000);
  const wide = quads.map((item) =>
    quad(item.subject, item.predicate, literal(`\u8a9e${item.object.value}`)),
  );
  const query = `${PREFIX} SELECT (COUNT(*) AS ?n) { ?s :p ?t }`;
  await streamed(quads).engine.execute({ query, maxRows: 60 });
  await rejected(
    () => streamed(wide).engine.execute({ query, maxRows: 60 }),
    SparqlLimitError,
  );
});

test("maxRows - a scan ends where its facts reach the limit", async () => {
  const { engine, seen } = streamed(facts(4000, 8));
  const text = "SELECT (COUNT(*) AS ?n) { ?s :p ?t }";
  await stopped(engine, text, { maxRows: 500 });
  assert.ok(seen.quads < 4000, `read ${seen.quads} quads`);
});

/** REPEATED reads the same facts many times in one request. */
const REPEATED: [name: string, text: string][] = [
  ["UNION", `SELECT * { ${Array(50).fill("{ ?s :p ?t }").join(" UNION ")} }`],
  ["a path", "SELECT * { ?s (!:q|!:r)* ?t }"],
];

for (const [name, text] of REPEATED) {
  test(`maxRows - every scan of ${name} counts`, async () => {
    const { engine, seen } = streamed(facts(30, 10_000));
    const error = await stopped(engine, text, { maxRows: 2000 });
    assert.equal(error.kind, "rows");
    assert.ok(seen.quads < 400, `read ${seen.quads} quads`);
  });
}

test("maxRows - the scan of EXISTS counts, and runs once", async () => {
  const text = `SELECT * { ${Array(50).fill("{ FILTER EXISTS { ?s :p ?t } }").join(" UNION ")} }`;
  const large = streamed(facts(400, 10_000));
  const error = await stopped(large.engine, text, { maxRows: 500 });
  assert.equal(error.kind, "rows");
  assert.ok(large.seen.quads < 200, `read ${large.seen.quads} quads`);
  const small = streamed(facts(30, 10_000));
  await small.engine.execute({ query: PREFIX + text, maxRows: 2000 });
  assert.equal(small.seen.quads, 30);
});

test("timeoutMs - a path looks at the clock at every scan", async () => {
  const chain = Array.from({ length: 60 }, (_, i) =>
    quad(
      namedNode(`urn:s${i}`),
      namedNode("urn:p"),
      namedNode(`urn:s${i + 1}`),
    ),
  );
  const { engine, seen } = streamed(chain, 5);
  const error = await stopped(engine, "SELECT * { :s0 :p+ ?x }", {
    timeoutMs: 20,
  });
  assert.equal(error.kind, "time");
  assert.ok(seen.scans < 10, `made ${seen.scans} scans`);
});

test("a failing stream fails the request", async () => {
  const store = {
    match: () =>
      new Readable({
        objectMode: true,
        read() {
          this.destroy(new Error("no connection"));
        },
      }),
  } as unknown as RdfStore;
  const engine = new WazooSparqlEngine({ store });
  for (const maxRows of [undefined, 10]) {
    await rejected(
      () => engine.execute({ query: "SELECT * { ?s ?p ?o }", maxRows }),
      Error,
      "no connection",
    );
  }
});

test("EXISTS in GROUP BY reads a store without a version", async () => {
  const { engine } = streamed(facts(3, 1));
  const response = await engine.execute({
    query: `${PREFIX} SELECT ?e (COUNT(*) AS ?n) { ?s :p ?t }
      GROUP BY (EXISTS { ?s :p "0" } AS ?e) ORDER BY ?n`,
  });
  assert.ok(response.kind === "select");
  assert.deepEqual(
    response.data.results.bindings.map(({ e, n }) => [e?.value, n?.value]),
    [
      ["true", "1"],
      ["false", "2"],
    ],
  );
});
