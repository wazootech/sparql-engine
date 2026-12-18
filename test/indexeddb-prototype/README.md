# IndexedDB update prototype

[Issue #164](https://github.com/wazootech/sparql-engine/issues/164) asks whether
buffered updates can use a single IndexedDB transaction. Yes, for every case
in this run. Keep the existing store and transaction hook.

This branch is evidence for review. Keep it out of the production package.

## Results

[Per-case results](results.tsv) cover the update cases in each suite.
Both store versions matched the in-memory baseline. No update divergences
were found.

| Suite                  | IndexedDB passes per version | Full gate |
| ---------------------- | ---------------------------: | --------: |
| Comunica update parity |                           22 |     22/22 |
| W3C SPARQL 1.1         |                          103 |   345/345 |
| W3C SPARQL 1.2         |                            3 |   249/249 |

The 1.1 count includes one expected syntax rejection. Only updates use
IndexedDB. Queries still use the original harness. The 1.1 runner compares
against Comunica or its designated reference. The 1.2 runner checks the
expected graph, including graph names in this prototype.

The browser seeds a fresh database for each update. It runs the engine with
the store's transaction factory. It then closes the store and reads the
persisted quads through a new connection. The existing comparators allow
blank node labels to differ while checking their relationships.

## Transaction decision

- Buffer changes by quad key. The last operation wins. Repeated adds yield
  one fact. A final delete removes even a previously stored fact.
- Keep the buffer private across awaited work. Start the IndexedDB
  readwrite transaction at commit. Queue its writes together.
- Wait for transaction completion before reporting success.
- Rollback clears both buffers. An abort leaves the previous graph intact.

The browser probe aborted the transaction after queuing a delete and a put.
The engine rejected the request and called rollback once. Reopening showed
the original graph. A subsequent write succeeded.

This tests an explicit abort in Chromium. It does not simulate a power loss
or cover Firefox and Safari.

## Reproduce

The run used engine `7c3abba`, Bun 1.4.5, Chromium 159.0.8154.6 and the
locked Comunica 5.4.1. Set `CHROMIUM_PATH` to use an installed Chromium.
Otherwise install the matching browser with `bunx playwright-core install chromium --only-shell`.

Run from the engine root for the published 0.3.7 store.

```sh
bun install --frozen-lockfile
bash test/indexeddb-prototype/run.sh
```

For 0.16.0, check out
[Worlds at 5b779c6](https://github.com/wazootech/worlds/tree/5b779c65d36986227d45c135fb646bae900939da)
next to this checkout. Build its SDK and IndexedDB packages.

```sh
(cd ../worlds && bun install --frozen-lockfile --ignore-scripts)
(cd ../worlds/packages/sdk && bun run build)
(cd ../worlds/packages/indexeddb && bun run build)
WORLDS_DIR="$(cd ../worlds && pwd)" bash test/indexeddb-prototype/run.sh
```

[Store implementation](https://github.com/wazootech/worlds/blob/5b779c65d36986227d45c135fb646bae900939da/packages/indexeddb/src/indexeddb/rdfjs-store/indexeddb-store.ts)
and [transaction buffer](https://github.com/wazootech/worlds/blob/5b779c65d36986227d45c135fb646bae900939da/packages/indexeddb/src/indexeddb/rdfjs-store/patch-transaction.ts).
