import { MemoryStore } from "@/store/memory-store.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";
import type { WazooSparqlTransaction } from "@/wazoo-sparql-engine.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

const INSERT = "INSERT DATA { <urn:a> <urn:p> 1 }";

/** engineCommitting is an engine whose transactions' commit resolves with `value`. */
function engineCommitting(value: unknown): WazooSparqlEngine {
  const transaction: WazooSparqlTransaction = {
    add: () => undefined,
    delete: () => undefined,
    commit: () => Promise.resolve(value),
    rollback: () => undefined,
  };
  return new WazooSparqlEngine({
    store: new MemoryStore(),
    createTransaction: () => transaction,
  });
}

test("update - returns what the transaction's commit resolved with", async () => {
  const commit = { warnings: ["w"] };
  assert.deepEqual(await engineCommitting(commit).execute({ query: INSERT }), {
    kind: "void",
    commit,
  });
});

test("update - has no commit when the commit resolved with nothing", async () => {
  const response = await engineCommitting(undefined).execute({ query: INSERT });
  assert.deepEqual(response, { kind: "void" });
  assert.equal("commit" in response, false);
});

test("update - a falsy commit value is still returned", async () => {
  assert.deepEqual(await engineCommitting(0).execute({ query: INSERT }), {
    kind: "void",
    commit: 0,
  });
});

test("update - without a transaction has no commit", async () => {
  const engine = new WazooSparqlEngine({ store: new MemoryStore() });
  assert.deepEqual(await engine.execute({ query: INSERT }), { kind: "void" });
});
