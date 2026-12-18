import { chromium } from "playwright-core";
import type { Quad } from "@rdfjs/types";
import type { MemoryStore } from "@/store/memory-store.ts";
import { DataFactory } from "@/term/mod.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";

async function start() {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
  });
  const page = await browser.newPage();
  await page.route("**/*", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html>" }),
  );
  await page.goto("https://prototype.invalid/");
  await page.addScriptTag({ path: process.env.IDB_BUNDLE! });
  return { page, browser };
}
let session: ReturnType<typeof start> | undefined;
/** finish closes the throwaway browser after one suite. */
export async function finish() {
  if (session) await (await session).browser.close();
}

/** executeUpdate uses the existing comparison code on a reopened IndexedDB snapshot. */
export async function executeUpdate(store: MemoryStore, query: string) {
  if (!process.env.IDB_BUNDLE)
    return new WazooSparqlEngine({ store }).execute({ query });
  const { page } = await (session ??= start());
  const seed = JSON.stringify(store.getQuads(null, null, null, null));
  const data = await page.evaluate(
    async ({ query, seed }) => {
      const prototype = globalThis as unknown as {
        runUpdate: (query: string, seed: Quad[]) => Promise<string>;
      };
      return prototype.runUpdate(query, JSON.parse(seed));
    },
    { query, seed },
  );
  store.removeMatches(null, null, null, null);
  for (const quad of JSON.parse(data) as Quad[])
    store.addQuad(DataFactory.fromQuad(quad));
  return { kind: "void" as const };
}

if (import.meta.main) {
  const { browser, page } = await start();
  try {
    console.log(browser.version(), await page.evaluate("probe()"));
  } finally {
    await browser.close();
  }
}

/** executeCase keeps the optional reference report on the same backend. */
export function executeCase(store: MemoryStore, query: string, kind: string) {
  return kind === "update"
    ? executeUpdate(store, query)
    : new WazooSparqlEngine({ store }).execute({ query });
}

/** reportUpdate emits a per-case ledger for the prototype. */
export function reportUpdate(
  item: { kind: string; id: string },
  status: string,
) {
  if (process.env.IDB_BUNDLE && item.kind === "update")
    console.log("CASE", item.id, status);
}
