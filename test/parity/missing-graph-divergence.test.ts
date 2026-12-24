import { MemoryStore, WazooSparqlEngine } from "@/mod.ts";
import { QueryEngine } from "@comunica/query-sparql-rdfjs-lite";
import { Store as OxigraphStore } from "oxigraph";
import assert from "node:assert/strict";
import { test } from "node:test";

/*
 * Documented divergence: Comunica gives GRAPH <iri> {} a solution when no such
 * graph exists. SPARQL 1.1 §18.6, W3C graph/graph-not-exist and Oxigraph do not
 * (issue #402). See `graph:graph-not-exist` in test/w3c/divergences.ts.
 */
test("GRAPH <iri> {} for a missing graph follows the spec, not Comunica", async () => {
  const query = "ASK { GRAPH <http://e/missing> {} }";
  const update =
    "INSERT DATA { GRAPH <http://e/g> { <http://e/a> <http://e/p> 1 } }";

  const store = new MemoryStore();
  const engine = new WazooSparqlEngine({ store });
  await engine.execute({ query: update });
  const answer = await engine.execute({ query });
  assert.ok(answer.kind === "ask");
  assert.equal(answer.data.boolean, false);

  const oxigraph = new OxigraphStore();
  oxigraph.update(update);
  assert.equal(oxigraph.query(query), false);

  // When this fails, Comunica follows the spec too: remove the divergence.
  const comunica = new QueryEngine();
  assert.equal(await comunica.queryBoolean(query, { sources: [store] }), true);
});
