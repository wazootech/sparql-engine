import { QueryEngine } from "@comunica/query-sparql-rdfjs-lite";
import { BgpEvaluator } from "@/evaluator/bgp-evaluator.ts";
import type { RdfQuad, RdfSource, RdfTerm } from "@/parser/rdf-terms.ts";
import { SparqlParser } from "@/parser/sparql-parser.ts";
import { MemoryStore } from "@/store/memory-store.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";
import * as fc from "fast-check";
import assert from "node:assert/strict";
import process from "node:process";
import { test } from "node:test";
import { Store as OxigraphStore } from "oxigraph";
import { isomorphicMultiset, selectRecord } from "../w3c/compare.ts";
import type { CanonicalTerm, RecordTerm } from "../w3c/compare.ts";
import { decliningLong, lookingUp, withoutPause } from "./lookup-stores.ts";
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

/** rowsOf evaluates a query, in which patterns of `long` quads are long. */
async function rowsOf(
  store: RdfSource<RdfQuad>,
  query: string,
  long?: number,
): Promise<Rows> {
  const parsed = new SparqlParser().parse(query);
  assert.ok(parsed.type === "query");
  const evaluator = new BgpEvaluator(store, { longPattern: long });
  const rows = await evaluator.evaluateBgp(parsed.where ?? []);
  return rows.map((row) => toRecord(Object.entries(row)));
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
 * A group after known solutions looks up their terms only. That must give the rows
 * of reading every pattern in full, whichever patterns count as long, and those of
 * Oxigraph and Comunica. Where the last two disagree, one of them is enough.
 */
test("OPTIONAL gives the same rows when it looks up known terms", async () => {
  let looked = 0;
  const property = fc.asyncProperty(
    optionalCase,
    fc.integer({ min: 1, max: 6 }),
    async ({ data, query }, long) => {
      const memory = new MemoryStore();
      const setup = new WazooSparqlEngine({ store: memory });
      await setup.execute({ query: `${PREFIXES}INSERT DATA { ${data} }` });
      const text = PREFIXES + query;
      const matchOnly = { match: memory.match.bind(memory) };
      const expected = await rowsOf(matchOnly, text);
      const asking = lookingUp(memory);
      let asked = false;
      const { matchAny } = asking;
      asking.matchAny = (...terms) => {
        asked = true;
        return matchAny!(...terms);
      };
      const stores = {
        memory,
        asking,
        withoutPause: withoutPause(memory),
        decliningLong: decliningLong(memory),
        declining: { ...matchOnly, matchAny: () => null },
      };
      for (const [name, store] of Object.entries(stores)) {
        const rows = await rowsOf(store, text, long);
        assert.ok(isomorphicMultiset(rows, expected), name);
      }
      if (asked) looked++;
      if (!isomorphicMultiset(expected, oxigraphRows(load(memory), text))) {
        const other = await comunicaRows(memory, text);
        assert.ok(isomorphicMultiset(expected, other), "Oxigraph and Comunica");
      }
    },
  );
  const numRuns = Number(process.env.OPTIONAL_FUZZ_RUNS ?? 500);
  const seed = Number(process.env.OPTIONAL_FUZZ_SEED ?? 439);
  await fc.assert(property, { seed, numRuns });
  assert.ok(looked > numRuns / 4, `${looked} of ${numRuns} looked terms up`);
});
