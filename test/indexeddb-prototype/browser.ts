import { contract } from "./contract.ts";
import { IndexeddbStore } from "@wazootech/worlds-indexeddb/rdfjs-store";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";
import { DataFactory } from "@/term/mod.ts";
import type { Quad } from "@rdfjs/types";

async function snapshot(store: IndexeddbStore) {
  return new Promise<Quad[]>((resolve, reject) => {
    const quads: Quad[] = [];
    const stream = store.match();
    stream.on("error", reject);
    stream.on("end", () => resolve(quads));
    stream.on("data", (quad: Quad) => quads.push(quad));
  });
}

async function runUpdate(query: string, seed: Quad[]) {
  const dbName = "prototype-" + crypto.randomUUID();
  const store = new IndexeddbStore({ dbName });
  try {
    await store.applyPatch({
      insertions: seed.map((item) => DataFactory.fromQuad(item)),
      deletions: [],
    });
    const engine = new WazooSparqlEngine({
      store,
      createTransaction: () => store.createTransaction(),
    });
    const result = await engine.execute({ query });
    if (result.kind !== "void") throw new Error("Expected an update");
  } finally {
    store.close();
  }
  const reopened = new IndexeddbStore({ dbName });
  try {
    return JSON.stringify(await snapshot(reopened));
  } finally {
    reopened.close();
    indexedDB.deleteDatabase(dbName);
  }
}
Object.assign(globalThis, { runUpdate });

async function probe() {
  const dbName = "prototype-" + crypto.randomUUID();
  const store = new IndexeddbStore({ dbName });
  try {
    return await contract(store, async () => {
      const reopened = new IndexeddbStore({ dbName });
      try {
        return await snapshot(reopened);
      } finally {
        reopened.close();
      }
    });
  } finally {
    store.close();
    indexedDB.deleteDatabase(dbName);
  }
}
Object.assign(globalThis, { probe });
