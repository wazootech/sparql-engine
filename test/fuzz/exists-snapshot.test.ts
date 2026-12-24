import type { RdfStore } from "@/parser/rdf-terms.ts";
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

/** rows gives the solutions of a query, or its error: some are not valid. */
async function rows(
  engine: WazooSparqlEngine,
  query: string,
): Promise<string[]> {
  let result;
  try {
    result = await engine.execute({ query: PREFIXES + query });
  } catch (error) {
    return [String(error)];
  }
  assert.ok(result.kind === "select");
  return result.data.results.bindings
    .map((row) =>
      Object.keys(row)
        .sort()
        .map((name) => `${name}=${JSON.stringify(row[name])}`)
        .join(" "),
    )
    .sort();
}

/**
 * A MemoryStore gives EXISTS the whole dataset. Any other store gives it only
 * what its patterns can match, which must lead to the same rows. A store with a
 * version also keeps those reads for later queries, and for concurrent ones.
 */
test("EXISTS gives the same rows from a partial snapshot", async () => {
  const property = fc.asyncProperty(existsCase, async ({ data, queries }) => {
    const memory = new MemoryStore();
    const engine = new WazooSparqlEngine({ store: memory });
    await engine.execute({ query: `${PREFIXES}INSERT DATA { ${data} }` });
    const expected: string[][] = [];
    for (const query of queries) {
      expected.push(await rows(engine, query));
    }
    const match = memory.match.bind(memory);
    const matchOnly = { match } as unknown as RdfStore;
    const versioned = { match, version: 1 } as unknown as RdfStore;
    const readsNarrowly = () => Promise.resolve(false);
    const reads = { match, readsNarrowly } as unknown as RdfStore;
    const kept = { match, readsNarrowly, version: 1 } as unknown as RdfStore;
    for (const store of [matchOnly, versioned, reads, kept]) {
      const other = new WazooSparqlEngine({ store });
      const together = queries.map((query) => rows(other, query));
      assert.deepEqual(await Promise.all(together), expected);
      for (const [index, query] of queries.entries()) {
        assert.deepEqual(await rows(other, query), expected[index], query);
      }
    }
  });
  const numRuns = Number(process.env.EXISTS_FUZZ_RUNS ?? 300);
  const seed = Number(process.env.EXISTS_FUZZ_SEED ?? 412);
  await fc.assert(property, { seed, numRuns });
});
