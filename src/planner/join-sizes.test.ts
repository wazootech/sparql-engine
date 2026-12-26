import assert from "node:assert/strict";
import { test } from "node:test";
import type { ScanEntry, TermBinding } from "@/evaluator/join-bindings.ts";
import { JoinSizes } from "@/planner/join-sizes.ts";
import { planJoins } from "@/planner/plan-joins.ts";
import { buildQuadIndex } from "@/quad-index.ts";
import { DataFactory } from "@/term/public.ts";

const { namedNode, quad, variable } = DataFactory;
const iri = (name: string) => namedNode(`urn:${name}`);

/** entry is a pattern `?from :p ?to` with the pairs that it matches. */
function entry(from: string, to: string, pairs: string[]): ScanEntry {
  const candidates = pairs.map((pair) => {
    const [subject, object] = pair.split(" ");
    return quad(iri(subject!), iri("p"), iri(object!));
  });
  return {
    subject: variable(from),
    predicate: iri("p"),
    object: variable(to),
    candidates,
  };
}

function sizesOf(entries: ScanEntry[], rows: TermBinding[] = [{}]) {
  const indexes = entries.map(({ candidates }) => buildQuadIndex(candidates));
  return new JoinSizes(entries, indexes, rows);
}

const lives = entry("a", "city", ["u1 big", "u2 big", "u3 big", "u4 small"]);
const lives2 = entry("b", "city", ["u1 big", "u2 big", "u3 big", "u5 other"]);

test("JoinSizes counts one shared variable exactly, also when uneven", () => {
  const sizes = sizesOf([lives, lives2]);
  assert.equal(sizes.grow(sizes.rowCount, [], 0), 4);
  assert.equal(sizes.grow(4, [0], 1), 9);
});

test("JoinSizes multiplies patterns that share nothing", () => {
  const sizes = sizesOf([lives, entry("x", "y", ["a b", "c d"])]);
  assert.equal(sizes.grow(4, [0], 1), 8);
});

test("JoinSizes counts the rows so far, and new rows after them", () => {
  const sizes = sizesOf([lives], [{ city: iri("big") }]);
  assert.equal(sizes.grow(sizes.rowCount, [], 0), 3);
  sizes.startFrom([{ city: iri("small") }, { city: iri("none") }]);
  assert.equal(sizes.grow(sizes.rowCount, [], 0), 1);
});

test("JoinSizes lets a row without a value join with every value", () => {
  const sizes = sizesOf([lives], [{ city: iri("small") }, { x: iri("x") }]);
  assert.equal(sizes.grow(sizes.rowCount, [], 0), 5);
});

test("JoinSizes counts only quads that agree on a repeated variable", () => {
  const sizes = sizesOf([entry("x", "x", ["a a", "a b", "b a"])]);
  assert.equal(sizes.grow(sizes.rowCount, [], 0), 1);
});

test("planJoins looks further than the smallest pattern", () => {
  // The third pattern is smallest, but shares nothing with the others.
  const pairs = (count: number, name: string) =>
    Array.from({ length: count }, (_, index) => `${name}${index} ${name}`);
  const entries = [
    entry("a", "city", pairs(10, "x")),
    entry("b", "city", pairs(10, "y")),
    entry("c", "d", pairs(5, "z")),
  ];
  // No one shares a city, so joining the first two leaves nothing.
  assert.deepEqual(planJoins([0, 1, 2], sizesOf(entries)), [0, 1, 2]);
});
