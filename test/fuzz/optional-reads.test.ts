import { QueryEngine } from "@comunica/query-sparql-rdfjs-lite";
import type { RdfStore, RdfTerm } from "@/parser/rdf-terms.ts";
import { MemoryStore } from "@/store/memory-store.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";
import fc from "fast-check";
import assert from "node:assert/strict";
import process from "node:process";
import { test } from "node:test";
import { Store as OxigraphStore } from "oxigraph";
import { isomorphicMultiset, selectRecord } from "../w3c/compare.ts";
import type { CanonicalTerm, RecordTerm } from "../w3c/compare.ts";
import { optionalCase } from "./optional-arbitrary.ts";

const PREFIXES = "PREFIX : <http://e/> ";
type Rows = RecordTerm[][];

const toRecord = (entries: [string, RdfTerm][]): RecordTerm[] =>
  selectRecord(
    Object.fromEntries(
      entries.map(([name, { termType, value }]) => [
        name,
        { termType, value } as CanonicalTerm,
      ]),
    ),
  );

/** Reads counts what a store without other methods is asked for. */
interface Reads {
  facts: number;
  narrow: number;
}

/** rowsOf runs the query on a store that gives this answer, or on MemoryStore. */
async function rowsOf(
  memory: MemoryStore,
  query: string,
  answer?: boolean,
): Promise<{ rows: Rows; reads: Reads }> {
  const reads = { facts: 0, narrow: 0 };
  const match = (...terms: (RdfTerm | null | undefined)[]) => {
    const [subject, predicate, object, graph] = terms;
    reads.facts += memory.countQuads(subject, predicate, object, graph);
    if (subject) reads.narrow++;
    return memory.match(...terms);
  };
  const readsNarrowly = () => Promise.resolve(answer);
  const store =
    answer === undefined
      ? memory
      : ({ match, readsNarrowly } as unknown as RdfStore);
  const result = await new WazooSparqlEngine({ store }).execute({ query });
  assert.ok(result.kind === "select");
  const kinds = { uri: "NamedNode", bnode: "BlankNode" } as const;
  const rows = result.data.results.bindings.map((row) =>
    toRecord(
      Object.entries(row).map(([name, { type, value }]) => [
        name,
        {
          termType: kinds[type as keyof typeof kinds] ?? "Literal",
          value,
        } as RdfTerm,
      ]),
    ),
  );
  return { rows, reads };
}

/** load copies the dataset, so that the engines hold the same blank nodes. */
function load(memory: MemoryStore): OxigraphStore {
  const written = (term: RdfTerm): string => {
    if (term.termType === "NamedNode") return `<${term.value}>`;
    if (term.termType === "BlankNode") return `_:${term.value}`;
    if (term.termType !== "Literal") return "";
    return `"${term.value}"^^<${term.datatype.value}>`;
  };
  const lines = memory
    .getQuads()
    .map((item) =>
      [item.subject, item.predicate, item.object, item.graph, null]
        .map((term) => (term === null ? "." : written(term)))
        .join(" "),
    );
  const store = new OxigraphStore();
  store.load(lines.join("\n"), { format: "application/n-quads" });
  return store;
}

const oxigraphRows = (store: OxigraphStore, query: string): Rows =>
  (store.query(query) as unknown as Map<string, RdfTerm>[]).map((row) =>
    toRecord([...row]),
  );

const comunica = new QueryEngine();
async function comunicaRows(store: MemoryStore, query: string): Promise<Rows> {
  const stream = await comunica.queryBindings(query, { sources: [store] });
  return (await stream.toArray()).map((row) =>
    toRecord([...row].map(([name, term]) => [name.value, term as RdfTerm])),
  );
}

/**
 * A pattern after known solutions is read for their subjects only. That must
 * give the rows of a store that is read for every subject, and those of Oxigraph
 * and Comunica. Where the last two disagree, one of them is enough.
 */
test("OPTIONAL gives the same rows when it reads only known subjects", async () => {
  let narrowed = 0;
  const property = fc.asyncProperty(optionalCase, async ({ data, query }) => {
    const memory = new MemoryStore();
    const setup = new WazooSparqlEngine({ store: memory });
    await setup.execute({ query: `${PREFIXES}INSERT DATA { ${data} }` });
    const text = PREFIXES + query;
    const wide = await rowsOf(memory, text, false);
    const narrow = await rowsOf(memory, text, true);
    assert.ok(isomorphicMultiset(narrow.rows, wide.rows), "every subject");
    const { rows } = await rowsOf(memory, text);
    assert.ok(isomorphicMultiset(rows, wide.rows), "MemoryStore");
    if (narrow.reads.narrow > wide.reads.narrow) narrowed++;
    // GRAPH <iri> looks for any quad of a graph when no read has found one.
    if (!/EXISTS|GRAPH :g/.test(query)) {
      assert.ok(
        narrow.reads.facts <= wide.reads.facts,
        `${narrow.reads.facts} > ${wide.reads.facts}`,
      );
    }
    if (!isomorphicMultiset(rows, oxigraphRows(load(memory), text))) {
      const other = await comunicaRows(memory, text);
      assert.ok(isomorphicMultiset(rows, other), "Oxigraph and Comunica");
    }
  });
  const numRuns = Number(process.env.OPTIONAL_FUZZ_RUNS ?? 500);
  const seed = Number(process.env.OPTIONAL_FUZZ_SEED ?? 439);
  await fc.assert(property, { seed, numRuns });
  assert.ok(narrowed > numRuns / 4, `${narrowed} of ${numRuns} read narrowly`);
});
