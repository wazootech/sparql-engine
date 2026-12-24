import type { RdfStore, RdfTerm } from "@/parser/rdf-terms.ts";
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

/** fullReads counts the scans that have neither a subject nor an object. */
async function fullReads(memory: MemoryStore, query: string): Promise<number> {
  let count = 0;
  const match = (...terms: (RdfTerm | null | undefined)[]) => {
    if (!terms[0] && !terms[2]) count++;
    return memory.match(...terms);
  };
  const store = { match } as unknown as RdfStore;
  try {
    await new WazooSparqlEngine({ store }).execute({ query: PREFIXES + query });
  } catch {
    // Some generated queries are not valid. They may still read.
  }
  return count;
}

/**
 * D1 walks everything for a scan with neither a subject nor an object. EXISTS
 * may add one of those to what the rest of the query reads, however many
 * patterns, groups and clauses it is in.
 */
test("EXISTS adds at most one full read to a query", async () => {
  const property = fc.asyncProperty(existsCase, async ({ data, queries }) => {
    const memory = new MemoryStore();
    const engine = new WazooSparqlEngine({ store: memory });
    await engine.execute({ query: `${PREFIXES}INSERT DATA { ${data} }` });
    for (const query of queries) {
      const most = (await fullReads(memory, withoutExists(query))) + 1;
      const made = await fullReads(memory, query);
      assert.ok(made <= most, `${made} full reads, not ${most}: ${query}`);
    }
  });
  const numRuns = Number(process.env.EXISTS_FUZZ_RUNS ?? 300);
  const seed = Number(process.env.EXISTS_FUZZ_SEED ?? 412);
  await fc.assert(property, { seed, numRuns });
});
