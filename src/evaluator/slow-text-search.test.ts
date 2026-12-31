import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStore, WazooSparqlEngine } from "@/mod.ts";

/** A query that joins `end` to a long text and one that almost occurs in it. */
function search(end: string): string {
  const doubled = Array.from(
    { length: 14 },
    (_, step) => `BIND(CONCAT(?t${step}, ?t${step}) AS ?t${step + 1})`,
  ).join(" ");
  return `SELECT ?found { BIND("${"a".repeat(64)}" AS ?t0) ${doubled}
    BIND(CONCAT(?t10, "b", ?t10) AS ?needle) ${end} }`;
}

for (const [end, expected] of [
  ["BIND(CONTAINS(?t14, ?needle) AS ?found)", "false"],
  ["BIND(STRBEFORE(?t14, ?needle) AS ?found)", ""],
  ["BIND(STRAFTER(?t14, ?needle) AS ?found)", ""],
]) {
  test(`${end.slice(5, 14)} doesn't slow down on repetitive text`, async () => {
    const engine = new WazooSparqlEngine({ store: new MemoryStore() });
    const started = performance.now();
    const result = await engine.execute({ query: search(end) });
    assert.ok(performance.now() - started < 3_000);
    assert.ok(result.kind === "select");
    assert.equal(result.data.results.bindings[0].found.value, expected);
  });
}
