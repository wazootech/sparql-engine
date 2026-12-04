import { MemoryStore } from "@/store/memory-store.ts";
import { MemoryTransaction } from "@/store/memory-transaction.ts";
import { DataFactory } from "@/term/mod.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

const { literal, namedNode, quad } = DataFactory;

/** item is a fresh triple for a number, so no two share an object. */
const item = (value: string) =>
  quad(namedNode("urn:s"), namedNode("urn:p"), literal(value));

/** STEPS are changes: + adds a triple and - deletes one. */
const STEPS = [
  ["+3"],
  ["-1"],
  ["-9"],
  ["+1"],
  ["+3", "+3", "-3"],
  ["-3", "+3"],
  ["-1", "+1"],
  ["-1", "+1", "-1"],
  ["-1", "-1", "+1", "+1", "+4"],
  ["+4", "-1", "+5", "-4", "+1", "+4"],
];

/** apply makes the changes on a store or a transaction. */
function apply(
  steps: string[],
  add: (value: string) => void,
  remove: (value: string) => void,
): void {
  for (const step of steps) {
    (step.startsWith("+") ? add : remove)(step.slice(1));
  }
}

const valuesOf = (store: MemoryStore) =>
  store.getQuads().map((found) => found.object.value);

for (const steps of STEPS) {
  test(`MemoryTransaction - ${steps.join(" ")} ends as direct writes do`, () => {
    const direct = new MemoryStore([item("1"), item("2")]);
    const store = new MemoryStore([item("1"), item("2")]);
    const transaction = new MemoryTransaction(store);
    apply(
      steps,
      (value) => direct.addQuad(item(value)),
      (value) => direct.removeQuad(item(value)),
    );
    apply(
      steps,
      (value) => transaction.add(item(value)),
      (value) => transaction.delete(item(value)),
    );
    assert.deepEqual(valuesOf(store), ["1", "2"]);
    transaction.commit();
    assert.deepEqual(valuesOf(store), valuesOf(direct));
  });
}

test("MemoryTransaction - writes each quad once", () => {
  const store = new MemoryStore();
  const transaction = new MemoryTransaction(store);
  for (let i = 0; i < 10; i++) {
    transaction.add(item("1"));
  }
  transaction.commit();
  assert.equal(store.version, 1);
  transaction.commit();
  assert.equal(store.version, 1);
});
