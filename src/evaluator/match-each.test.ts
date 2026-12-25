import { matchEach } from "@/evaluator/match-each.ts";
import type { RdfStore, RdfTerm } from "@/parser/rdf-terms.ts";
import { MemoryStore } from "@/store/memory-store.ts";
import { DataFactory } from "@/term/mod.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

const { namedNode, quad } = DataFactory;
const p = namedNode("urn:p");
const subjects = Array.from({ length: 10 }, (_, i) => namedNode(`urn:s${i}`));
const memory = new MemoryStore(subjects.map((term) => quad(term, p, term)));
const patterns = subjects.map((subject) => ({
  subject,
  predicate: p,
  object: null,
  graph: null,
}));

test("matchEach - gives the quads in the order of the patterns", async () => {
  let running = 0;
  let most = 0;
  const store = {
    match: (...terms: (RdfTerm | null | undefined)[]) => {
      running++;
      most = Math.max(most, running);
      return memory.match(...terms).on("end", () => running--);
    },
  } as unknown as RdfStore;
  const found = await matchEach(store, patterns);
  assert.deepEqual(
    found.map((quads) => quads.map((item) => item.subject.value)),
    subjects.map((subject) => [subject.value]),
  );
  assert.equal(most, 4);
  assert.deepEqual(await matchEach(store, []), []);
});

test("matchEach - starts no more reads after one has failed", async () => {
  let reads = 0;
  const store = {
    match: (...terms: (RdfTerm | null | undefined)[]) => {
      reads++;
      if (reads === 1) throw new Error("down");
      return memory.match(...terms);
    },
  } as unknown as RdfStore;
  await assert.rejects(matchEach(store, patterns), /down/);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(reads <= 4, `${reads} reads`);
});
