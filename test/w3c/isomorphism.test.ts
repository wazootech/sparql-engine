import assert from "node:assert/strict";
import { test } from "node:test";
import type { RecordTerm } from "./compare.ts";
import { isomorphicMultiset } from "./compare.ts";

const iri = (value: string): RecordTerm => ({ termType: "NamedNode", value });

/** graph reads edges like "a p b"; the nodes a to h are blank. */
function graph(edges: string): RecordTerm[][] {
  return edges
    .split(", ")
    .map((edge) =>
      edge
        .split(" ")
        .map((name) =>
          /^[a-h]$/.test(name)
            ? { termType: "BlankNode", value: name }
            : iri(name),
        ),
    );
}

test("symmetric graphs are equal under any names", () => {
  const square = graph("a p b, b p c, c p d, d p a");
  assert.ok(isomorphicMultiset(square, graph("a p c, c p b, b p d, d p a")));
  assert.ok(isomorphicMultiset(square, graph("h p f, f p e, e p g, g p h")));
  const pairs = graph("a p b, c p d, e p f");
  assert.ok(isomorphicMultiset(pairs, graph("a p f, b p e, c p d")));
});

test("graphs that only look alike locally are different", () => {
  const square = graph("a p b, b p c, c p d, d p a");
  assert.ok(!isomorphicMultiset(square, graph("a p b, b p a, c p d, d p c")));
  assert.ok(!isomorphicMultiset(square, graph("a p b, b p c, c p d, d q a")));
  assert.ok(!isomorphicMultiset(graph("a p b"), graph("a p a")));
  assert.ok(!isomorphicMultiset(graph("a p X, a q X"), graph("a p X, b q X")));
});
