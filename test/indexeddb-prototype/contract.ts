import type { IndexeddbStore } from "@wazootech/worlds-indexeddb/rdfjs-store";
import type { Quad } from "@rdfjs/types";
import { DataFactory } from "@/term/mod.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";

function check(condition: boolean, name: string) {
  if (!condition) throw new Error(name);
}

/** contract probes transaction behavior outside the differential fixtures. */
export async function contract(
  store: IndexeddbStore,
  read: () => Promise<Quad[]>,
) {
  const { namedNode, literal, quad } = DataFactory;
  const original = quad(
    namedNode("urn:ethan"),
    namedNode("urn:name"),
    literal("Ethan"),
  );
  const other = quad(
    namedNode("urn:gregory"),
    namedNode("urn:name"),
    literal("Gregory"),
  );
  const onlyOriginal = async () => {
    const rows = await read();
    return rows.length === 1 && original.equals(rows[0]);
  };
  const batch = store.createTransaction();
  batch.add(original);
  batch.add(original);
  batch.add(other);
  batch.delete(other);
  await new Promise((resolve) => setTimeout(resolve, 10));
  check((await read()).length === 0, "buffer leaked");
  await batch.commit();
  check(await onlyOriginal(), "add/delete netting");
  const replace = store.createTransaction();
  replace.delete(original);
  replace.add(original);
  await replace.commit();
  check(await onlyOriginal(), "delete/add netting");
  const discard = store.createTransaction();
  discard.delete(original);
  discard.add(other);
  discard.rollback();
  await discard.commit();
  check(await onlyOriginal(), "rollback did not clear buffers");
  let rollbacks = 0;
  const engine = new WazooSparqlEngine({
    store,
    createTransaction: () => {
      const transaction = store.createTransaction();
      const rollback = transaction.rollback.bind(transaction);
      transaction.rollback = () => {
        rollbacks++;
        rollback();
      };
      return transaction;
    },
  });
  // Abort a real readwrite transaction after both the delete and put are queued.
  const put = IDBObjectStore.prototype.put;
  let aborted = false;
  IDBObjectStore.prototype.put = function (...args: Parameters<typeof put>) {
    const request = put.apply(this, args);
    this.transaction.abort();
    aborted = true;
    return request;
  };
  let failed = false;
  try {
    await engine.execute({
      query:
        'DELETE DATA { <urn:ethan> <urn:name> "Ethan" }; INSERT DATA { <urn:gregory> <urn:name> "Gregory" }',
    });
  } catch {
    failed = true;
  } finally {
    IDBObjectStore.prototype.put = put;
  }
  check(
    aborted && failed && rollbacks === 1,
    "failed commit did not trigger rollback",
  );
  check(await onlyOriginal(), "partial write survived abort");
  await engine.execute({
    query: 'INSERT DATA { <urn:gregory> <urn:name> "Gregory" }',
  });
  check((await read()).length === 2, "write after abort failed");
  return "buffer isolation, netting, rollback, atomic abort and recovery passed";
}
