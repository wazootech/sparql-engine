import assert from "node:assert/strict";
import { test } from "node:test";
import { DataFactory } from "@/term/public.ts";
import { blankNodeLabels } from "@/serialize/blank-node-labels.ts";

const { namedNode, literal, quad, blankNode } = DataFactory;
const p = namedNode("urn:p");

test("blankNodeLabels keeps a safe label and suffixes an escaped one that collides", () => {
  const labels = blankNodeLabels([
    quad(blankNode("a..b"), p, blankNode("a._x2E_b")),
    quad(blankNode("a._x2E_b_1"), p, blankNode(".c")),
    // Escapes to "a._x2E_b_2", which "a..b" took first.
    quad(blankNode("a..b_2"), p, blankNode("a..b")),
  ]);
  assert.deepStrictEqual(Object.fromEntries(labels), {
    "a._x2E_b": "a._x2E_b",
    "a._x2E_b_1": "a._x2E_b_1",
    "a..b": "a._x2E_b_2",
    ".c": "_x2E_c",
    "a..b_2": "a._x2E_b_2_1",
  });
});

test("blankNodeLabels reads blank nodes inside triple terms and graph names", () => {
  const inner = quad(blankNode("x y"), p, blankNode("z"));
  const labels = blankNodeLabels([
    quad(namedNode("urn:s"), p, inner, blankNode("g")),
    quad(namedNode("urn:s"), p, literal("x_x20_y")),
  ]);
  assert.deepStrictEqual([...labels.keys()].sort(), ["g", "x y", "z"]);
  assert.strictEqual(labels.get("x y"), "x_x20_y");
});
