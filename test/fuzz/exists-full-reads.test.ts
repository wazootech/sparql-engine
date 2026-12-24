import type { RdfStore, RdfTerm } from "@/parser/rdf-terms.ts";
import { expressionContainsExists } from "@/evaluator/expression-utils.ts";
import { pipelineNeedsExistsIndex } from "@/evaluator/select-having.ts";
import {
  SparqlParser,
  type Pattern,
  type SelectQuery,
} from "@/parser/sparql-parser.ts";
import { MemoryStore } from "@/store/memory-store.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";
import fc from "fast-check";
import assert from "node:assert/strict";
import process from "node:process";
import { test } from "node:test";
import { existsCase } from "./exists-arbitrary.ts";

const PREFIXES =
  "PREFIX : <http://e/> " +
  "PREFIX rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> ";

/** withoutExists empties every EXISTS, which then holds and reads nothing. */
function withoutExists(query: string): string {
  const start = query.search(/(NOT )?EXISTS \{ /);
  if (start < 0) return query;
  let end = query.indexOf("{", start);
  let depth = 0;
  do {
    if (query[end] === "{") depth++;
    if (query[end] === "}") depth--;
    end++;
  } while (depth > 0);
  return `${query.slice(0, start)}EXISTS {}${withoutExists(query.slice(end))}`;
}

/**
 * preparesExists reports whether EXISTS is reached. Any EXISTS in a WHERE clause
 * is, but one in the projection, GROUP BY, HAVING or ORDER BY of a subquery only
 * when the subquery runs, which in GRAPH ?g takes a named graph.
 */
function preparesExists(query: SelectQuery, named: boolean, runs = true) {
  const reached = (pattern: Pattern, inner: boolean): boolean => {
    switch (pattern.type) {
      case "filter":
      case "bind":
        return expressionContainsExists(pattern.expression);
      case "query":
        return preparesExists(pattern as unknown as SelectQuery, named, inner);
      case "optional":
      case "minus":
      case "union":
      case "group":
        return pattern.patterns.some((item) => reached(item, inner));
      case "graph": {
        const each = pattern.name.termType !== "Variable" || named;
        return !!pattern.patterns?.some((item) => reached(item, inner && each));
      }
      default:
        return false;
    }
  };
  const where: boolean = !!query.where?.some((item) => reached(item, runs));
  return where || (runs && pipelineNeedsExistsIndex(query));
}

/** Cost is what a query asks a store for. A full read names no subject or object. */
interface Cost {
  fullReads: number;
  calls: number;
  quads: number;
}

/** costOf runs the query on a store that gives this answer, if any. */
async function costOf(
  memory: MemoryStore,
  query: string,
  narrow?: boolean,
): Promise<Cost> {
  const cost = { fullReads: 0, calls: 0, quads: 0 };
  const match = (...terms: (RdfTerm | null | undefined)[]) => {
    if (!terms[0] && !terms[2]) cost.fullReads++;
    cost.calls++;
    const [subject = null, predicate = null, object = null, graph = null] =
      terms;
    cost.quads += memory.getQuads(subject, predicate, object, graph).length;
    return memory.match(...terms);
  };
  const readsNarrowly = () => Promise.resolve(narrow);
  const store = narrow === undefined ? { match } : { match, readsNarrowly };
  const engine = new WazooSparqlEngine({
    store: store as unknown as RdfStore,
    createTransaction: () => ({
      add: () => {},
      delete: () => {},
      commit: () => Promise.resolve(),
      rollback: () => {},
    }),
  });
  try {
    await engine.execute({ query: PREFIXES + query });
  } catch {
    // Some generated queries are not valid. They may still read.
  }
  return cost;
}

/** reachesExists reports whether a valid SELECT query reads for an EXISTS. */
function reachesExists(query: string, named: boolean): boolean {
  try {
    const parsed = new SparqlParser().parse(PREFIXES + query) as SelectQuery;
    return preparesExists(parsed, named);
  } catch {
    return false; // It reads nothing.
  }
}

/**
 * mostCost is what the text costs without EXISTS, and one full read for each of
 * its SELECT queries that reaches one.
 */
async function mostCost(
  memory: MemoryStore,
  text: string,
  selects: string[],
): Promise<Cost> {
  const { fullReads, calls, quads } = await costOf(memory, withoutExists(text));
  const all = memory.getQuads(null, null, null, null);
  const named = all.some((item) => item.graph.termType !== "DefaultGraph");
  const more = selects.filter((item) => reachesExists(item, named)).length;
  return {
    fullReads: fullReads + more,
    calls: calls + more,
    quads: quads + more * all.length,
  };
}

/**
 * updateOf makes an operation of each query, after one that only makes the
 * update keep pending changes. None changes what the next one reads.
 */
function updateOf(queries: string[]): string {
  const operations = queries.map((query) => `INSERT {} WHERE { { ${query} } }`);
  return ["DELETE DATA { :none :none :none }", ...operations].join(" ; ");
}

/** checkCost compares the reads of stores with each answer to the most allowed. */
async function checkCost(memory: MemoryStore, text: string, selects: string[]) {
  const most = await mostCost(memory, text, selects);
  const made = await costOf(memory, text);
  const limit = `${JSON.stringify(most)}: ${text}`;
  assert.ok(
    made.fullReads <= most.fullReads,
    `${made.fullReads} full reads, not ${limit}`,
  );
  assert.deepEqual(await costOf(memory, text, true), made, text);
  const once = await costOf(memory, text, false);
  const within =
    once.fullReads <= most.fullReads &&
    once.calls <= most.calls &&
    once.quads <= most.quads;
  assert.ok(within, `${JSON.stringify(once)}, not ${limit}`);
}

/**
 * D1 walks everything for a scan with neither a subject nor an object. EXISTS
 * may add one of those to what the rest of the query reads, however many
 * patterns, groups and clauses it is in, and none if it is never reached. For a
 * store that does not read narrowly, that one read is also all it may add. In an
 * update, this holds for each operation.
 */
test("EXISTS adds at most one full read to a query or operation", async () => {
  const property = fc.asyncProperty(existsCase, async ({ data, queries }) => {
    const memory = new MemoryStore();
    const engine = new WazooSparqlEngine({ store: memory });
    await engine.execute({ query: `${PREFIXES}INSERT DATA { ${data} }` });
    for (const query of queries) await checkCost(memory, query, [query]);
    for (const count of [1, 2]) {
      const some = queries.slice(0, count);
      // Inside a subquery, the operation prepares EXISTS like SELECT *.
      const selects = some.map((query) => `SELECT * { { ${query} } }`);
      await checkCost(memory, updateOf(some), selects);
    }
  });
  const numRuns = Number(process.env.EXISTS_FUZZ_RUNS ?? 300);
  const seed = Number(process.env.EXISTS_FUZZ_SEED ?? 412);
  await fc.assert(property, { seed, numRuns });
});
