import type { RdfQuad, RdfTerm } from "@/parser/rdf-terms.ts";
import { MemoryStore } from "@/store/memory-store.ts";
import {
  people,
  short,
} from "@/wazoo-sparql-engine-join-lookups-test-helpers.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

/* How a join of a MemoryStore looks terms up in its indexes (issue #411). */

const JOIN = "SELECT * { ?s :team :team3 ; :name ?n }";

/** ReadStore lists the reads of a MemoryStore, which the engine calls itself. */
class ReadStore extends MemoryStore {
  public readonly reads: string[] = [];
  public override getQuads(...terms: (RdfTerm | null)[]): RdfQuad[] {
    const quads = super.getQuads(...terms);
    this.reads.push(
      `${terms.slice(0, 3).map(short).join(" ")} ${quads.length}`,
    );
    return quads;
  }
}

/** memoryReads runs a query on people in memory. */
async function memoryReads(count: number, query: string): Promise<string[]> {
  const store = new ReadStore(people(count));
  await new WazooSparqlEngine({ store }).execute({
    query: `PREFIX : <http://e/> ${query}`,
  });
  return store.reads;
}

test("MemoryStore is asked for each known term", async () => {
  const bySubject = await memoryReads(6000, JOIN);
  assert.equal(bySubject.length, 121);
  assert.equal(bySubject[0], "? team team3 120");
  assert.ok(bySubject.slice(1).every((read) => /^p\d+ name \? 1$/.test(read)));
  assert.deepEqual(
    await memoryReads(6000, "SELECT * { :p7 :team ?t . ?s :team ?t }"),
    ["p7 team ? 1", "? team team7 120"],
  );
});

test("MemoryStore is read in full for many terms or a short pattern", async () => {
  // Looking up 1,500 names counts as more work than reading 6,000 quads.
  assert.deepEqual(
    await memoryReads(6000, "SELECT * { ?s :name ?n ; :on :call }"),
    ["? on call 1500", "? name ? 6000"],
  );
  assert.deepEqual(await memoryReads(999, JOIN), [
    "? team team3 20",
    "? name ? 999",
  ]);
  assert.equal((await memoryReads(1000, JOIN)).length, 21);
});
