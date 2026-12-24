import { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { RdfQuad } from "@/parser/rdf-terms.ts";
import { MemoryStore } from "@/store/memory-store.ts";
import { PendingChangesStore } from "@/store/pending-changes-store.ts";
import { DataFactory } from "@/term/mod.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

/** WorkedLimits adds up the work that counts. */
class WorkedLimits extends ExecutionLimits {
  public units = 0;

  public override countWork(units: number): void {
    this.units += units;
    super.countWork(units);
  }
}

const { literal, namedNode, quad } = DataFactory;
const graph = namedNode("http://e/g");
const other = namedNode("http://e/other");
const quadAt = (index: number, name = graph): RdfQuad =>
  quad(
    namedNode(`http://e/s${index}`),
    namedNode("http://e/p"),
    literal("v"),
    name,
  );

const storeOf = (size: number): MemoryStore =>
  new MemoryStore(Array.from({ length: size }, (_, index) => quadAt(index)));

/** workOf returns what one check of the graph answers and costs. */
async function workOf(pending: PendingChangesStore, limits: WorkedLimits) {
  const before = limits.units;
  const held = await pending.holdsQuad(graph);
  return { held, work: limits.units - before };
}

test("holdsQuad costs the same for a graph of any size", async () => {
  const works: number[] = [];
  for (const size of [10, 20_000]) {
    const limits = new WorkedLimits();
    const pending = new PendingChangesStore(storeOf(size), limits);
    pending.delete(quadAt(0));
    const { held, work } = await workOf(pending, limits);
    assert.equal(held, true);
    works.push(work);
  }
  assert.equal(works[0], works[1]);
});

test("holdsQuad counts the quads up to the first one kept", async () => {
  const limits = new WorkedLimits();
  const pending = new PendingChangesStore(storeOf(1000), limits);
  // Enough changes elsewhere that their number alone does not answer.
  for (let index = 0; index < 1000; index++) {
    pending.add(quadAt(index, other));
  }
  const first = await workOf(pending, limits);
  assert.equal(first.held, true);
  pending.delete(quadAt(0));
  pending.delete(quadAt(1));
  const third = await workOf(pending, limits);
  assert.equal(third.held, true);
  assert.ok(
    first.work < 500 && third.work < 500,
    `${first.work}, ${third.work}`,
  );
  assert.ok(third.work > first.work);
});

test("holdsQuad reads an emptied graph once", async () => {
  const limits = new WorkedLimits();
  const pending = new PendingChangesStore(storeOf(1000), limits);
  for (let index = 0; index < 1000; index++) {
    pending.delete(quadAt(index));
  }
  assert.equal((await workOf(pending, limits)).held, false);
  const again = await workOf(pending, limits);
  assert.equal(again.held, false);
  assert.ok(again.work < 500, `${again.work}`);
});

test("holdsQuad agrees with match() after any changes", async () => {
  const size = 3;
  const actions = Array.from({ length: 2 * (size + 1) }, (_, index) => index);
  // Every sequence of four changes to three stored quads and one that is not.
  for (let code = 0; code < actions.length ** 4; code++) {
    const pending = new PendingChangesStore(storeOf(size));
    for (let step = 0, rest = code; step < 4; step++) {
      const action = rest % actions.length;
      rest = Math.floor(rest / actions.length);
      const item = quadAt(action >> 1);
      if (action % 2 === 0) {
        pending.add(item);
      } else {
        pending.delete(item);
      }
      const matched = await new Promise<number>((resolve) => {
        let count = 0;
        const stream = pending.match(null, null, null, graph);
        stream.on("data", () => count++);
        stream.on("end", () => resolve(count));
      });
      assert.equal(await pending.holdsQuad(graph), matched > 0, `${code}`);
    }
  }
});

test("many operations that check a large graph stay within maxRows", async () => {
  const engine = new WazooSparqlEngine({ store: storeOf(20_000) });
  const operations = Array.from(
    { length: 100 },
    (_, index) =>
      `INSERT { :new${index} :p ${index} } WHERE { GRAPH :g { OPTIONAL { :new${index} :p ?old } } }`,
  );
  await engine.execute({
    query: `PREFIX : <http://e/> ${operations.join(" ;\n")}`,
    maxRows: 1000,
  });
  const result = await engine.execute({
    query: "SELECT (COUNT(*) AS ?n) { ?s ?p ?o }",
  });
  assert.ok(result.kind === "select");
  assert.equal(result.data.results.bindings[0].n.value, "100");
});
