/**
 * Documented-divergence allowlist for the W3C differential runner.
 *
 * Per the "Decide whether to adopt the W3C SPARQL 1.1 suite as the shared
 * fixture base" resolution, the parity-gap count is the tracked metric and
 * allowlist entries exist ONLY for documented decisions where the wazoo
 * engine is spec-correct and Comunica lite deviates (e.g. the malformed
 * regex throw) — never for unimplemented surface. Each entry's value is the
 * documented reason, mirroring the divergence list on the wayfinder map.
 *
 * Key format: `<category>:<manifest-local-name>`.
 */
export const documentedDivergences: Record<string, string> = {
  // COUNT inside GRAPH with no GROUP BY: the subquery yields one solution per
  // named graph (empty matches still produce COUNT=0), so the outer query has
  // two rows — one per graphData entry. Comunica lite collapses them into a
  // single ungrouped row and drops the ?g binding. Wazoo matches the W3C
  // reference. (SPARQL 1.1 Query §18.2.2.2 aggregation, §13.3 GRAPH.)
  "aggregates:agg-empty-group-count-graph":
    "Wazoo returns the two spec rows (singleton -> 0, pair -> 2); Comunica collapses to one ungrouped row and drops ?g. SPARQL 1.1 Query §18.2.2.2/§13.3.",

  // VALUES inside GRAPH binding the same variable as the graph name: the
  // VALUES row binds ?g and ?t, and GRAPH ?g joins those with the named
  // graphs, keeping ?g bound. Wazoo returns the three reference rows
  // (matching graph.ttl); Comunica lite drops the ?g binding and returns two.
  // (SPARQL 1.1 Query §10.2 VALUES, §13.3 GRAPH.)
  "bindings:graph":
    "Wazoo keeps ?g bound through VALUES-in-GRAPH (3 rows, matching graph.ttl); Comunica drops ?g (2 rows). SPARQL 1.1 Query §10.2/§13.3.",

  // GRAPH <iri> {} where no such graph exists: Graph(IRI, P) is the empty
  // multiset, whatever P is. Comunica lite returns P's solutions. The sparql10
  // graph category is not vendored, so
  // test/parity/missing-graph-divergence.test.ts covers this directly.
  // (SPARQL 1.1 Query §18.6.)
  "graph:graph-not-exist":
    "Wazoo returns no solution for GRAPH <iri> {} when the graph does not exist; Comunica returns one. SPARQL 1.1 Query §18.6.",

  // VALUES inside GRAPH ?g without ?g: each row joins with every named graph
  // and ?g is bound. Comunica returns the rows once, without ?g.
  "bindings:graph-no-var":
    "Wazoo binds ?g to each named graph (4 rows, matching graph-no-var.ttl); Comunica drops ?g (2 rows). SPARQL 1.1 Query §13.3/§18.6.",

  // The same with FROM NAMED: only the graphs it names are in the dataset, so
  // GRAPH ?g has no solution for any other IRI. Comunica keeps those rows.
  "bindings:graph-from-named-1":
    "Wazoo returns the 2 rows for ex:g1 (matching graph-from-named-1.srx); Comunica also returns rows for graphs outside the dataset. SPARQL 1.1 Query §13.2/§18.6.",
  "bindings:graph-from-named-2":
    "Wazoo returns the 1 row for ex:g1 (matching graph-from-named-2.srx); Comunica also returns rows for graphs outside the dataset. SPARQL 1.1 Query §13.2/§18.6.",

  // GRAPH <iri> around VALUES: ex:g2 is outside the dataset and ex:unknown does
  // not exist, so neither has a solution. Comunica keeps both rows.
  "bindings:graph-from-named-3":
    "Wazoo returns the 1 row for ex:g1 (matching graph-from-named-3.srx); Comunica also returns rows for graphs outside the dataset. SPARQL 1.1 Query §13.2/§18.6.",

  // LOAD ... SILENT: a failed remote retrieval must be ignored, leaving the
  // store unchanged. Wazoo honors SILENT; Comunica lite has no loader for
  // the somescheme:// IRI and throws a query-source identification error.
  // (SPARQL 1.1 Update §3.1.3 LOAD.)
  "update-silent:load-silent":
    "Wazoo ignores the unloadable somescheme:// IRI per SILENT; Comunica lite throws a query-source identification error. SPARQL 1.1 Update §3.1.3.",

  // LOAD ... INTO GRAPH ... SILENT: same as LOAD SILENT, but targeting a
  // named graph. Wazoo honors SILENT and leaves the graph unchanged;
  // Comunica lite throws on the unloadable IRI. (SPARQL 1.1 Update §3.1.3.)
  "update-silent:load-into-silent":
    "Wazoo ignores the unloadable somescheme:// IRI per SILENT; Comunica lite throws a query-source identification error. SPARQL 1.1 Update §3.1.3.",
};
