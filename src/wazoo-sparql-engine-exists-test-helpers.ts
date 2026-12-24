import { MemoryStore } from "@/store/memory-store.ts";
import { WazooSparqlEngine } from "@/wazoo-sparql-engine.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

const PREFIX = "PREFIX : <http://e/> ";

const DATA =
  "INSERT DATA { :a :v 1 . :b :v 2 . :c :v 3 . :a :p :b . :b :p :c . " +
  ":c :q :a . :b :q :b . :a :w :g1 . :b :w :nog . GRAPH :g1 { :a :v 1 . :b :p :a } GRAPH :g2 { :b :v 2 } }";

/** Case is an EXISTS body and the ?x of :a, :b and :c for which it holds. */
export interface Case {
  name: string;
  body: string;
  holds: string;
}

/** testCases checks EXISTS and NOT EXISTS, which split the three rows. */
export function testCases(group: string, cases: Case[]): void {
  for (const { name, body, holds } of cases) {
    test(`EXISTS scoping - ${group}: ${name}`, async () => {
      const engine = await loadedEngine();
      const rest = [..."abc"].filter((row) => !holds.includes(row)).join("");
      assert.equal(await matching(engine, `EXISTS { ${body} }`), holds);
      assert.equal(await matching(engine, `NOT EXISTS { ${body} }`), rest);
    });
  }
}

async function matching(
  engine: WazooSparqlEngine,
  condition: string,
): Promise<string> {
  const query = `${PREFIX}SELECT ?x { ?x :v ?v FILTER ${condition} }`;
  const result = await engine.execute({ query });
  assert.ok(result.kind === "select");
  return result.data.results.bindings
    .map((row) => String(row["x"].value).replace("http://e/", ""))
    .sort()
    .join("");
}

/** holdsAlone reports whether EXISTS holds with an empty outer solution. */
export async function holdsAlone(body: string): Promise<boolean> {
  const engine = await loadedEngine();
  const query = `${PREFIX}ASK { FILTER EXISTS { ${body} } }`;
  const result = await engine.execute({ query });
  assert.ok(result.kind === "ask");
  return result.data.boolean;
}

async function loadedEngine(): Promise<WazooSparqlEngine> {
  const engine = new WazooSparqlEngine({ store: new MemoryStore() });
  await engine.execute({ query: PREFIX + DATA });
  return engine;
}
