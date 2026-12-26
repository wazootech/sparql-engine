import assert from "node:assert/strict";
import { test } from "node:test";
import type { ScanEntry, TermBinding } from "@/evaluator/join-bindings.ts";
import { patternRelation } from "@/planner/join-relation.ts";
import { JoinSizes } from "@/planner/join-sizes.ts";
import { nextJoins, searchOrder } from "@/planner/plan-joins.ts";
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
  const patterns = entries.map((item) =>
    patternRelation(item, buildQuadIndex(item.candidates)),
  );
  return new JoinSizes(patterns, rows);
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
  const sizes = sizesOf([lives, lives2], [{ city: iri("big") }]);
  assert.equal(sizes.grow(sizes.rowCount, [], 0), 3);
  sizes.joined(1, [{ city: iri("small") }, { city: iri("none") }]);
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

test("searchOrder looks further than the smallest pattern", () => {
  // The third pattern is smallest, but shares nothing with the others.
  const pairs = (count: number, name: string) =>
    Array.from({ length: count }, (_, index) => `${name}${index} ${name}`);
  const entries = [
    entry("a", "city", pairs(10, "x")),
    entry("b", "city", pairs(10, "y")),
    entry("c", "d", pairs(5, "z")),
  ];
  // No one shares a city, so joining the first two leaves nothing.
  assert.deepEqual(searchOrder([0, 1, 2], sizesOf(entries), 3), [0, 1, 2]);
});

test("JoinSizes forgets the old rows' variables", () => {
  const entries = [lives, lives2, entry("x", "y", ["a b"])];
  const sizes = sizesOf(entries, [{ city: iri("big") }, { x: iri("a") }]);
  sizes.grow(4, [0], 1);
  sizes.joined(2, [{ x: iri("a") }]);
  assert.equal(sizes.grow(4, [0], 1), 9);
});

test("JoinSizes stays finite for a hundred patterns", () => {
  const pairs = Array.from(
    { length: 1000 },
    (_, index) => `x${index % 10} ${index}`,
  );
  const entries = Array.from({ length: 100 }, (_, index) =>
    entry("x", `o${index}`, pairs),
  );
  const sizes = sizesOf(entries);
  const joined = entries.map((_, index) => index).slice(0, 99);
  assert.ok(Math.abs(sizes.grow(1, joined, 99) - 100) < 1e-6);
});

test("nextJoins sees a bad join that is several steps away", () => {
  // With 0 the first four joins are smaller, and the fifth is large.
  const sizes = {
    rowCount: 1,
    isCloseTo: () => false,
    hasOneEach: () => false,
    grow: (_size: number, joined: readonly number[], next: number) => {
      if (next !== 0 && !joined.includes(0)) return 3;
      return joined.length < 4 ? 2 : 900;
    },
  };
  assert.deepEqual(
    nextJoins([0, 1, 2, 3, 4, 5], sizes as unknown as JoinSizes),
    [1],
  );
});

test("hasOneEach needs a value that occurs once, in every row", () => {
  const person = { a: iri("u1") };
  assert.equal(sizesOf([lives], [person]).hasOneEach(0), true);
  assert.equal(sizesOf([lives], [{ city: iri("big") }]).hasOneEach(0), false);
  const partly = [person, { x: iri("x") }];
  assert.equal(sizesOf([lives], partly).hasOneEach(0), false);
});

test("nextJoins plans again after a join that isn't one to one", () => {
  const rows = [{ a: iri("u1"), city: iri("big") }];
  const one = entry("a", "x", ["u1 x1", "u2 x2"]);
  const many = entry("city", "y", ["big y1", "big y2", "small y3"]);
  const two = entry("a", "z", ["u1 z1", "u2 z2"]);
  assert.deepEqual(
    nextJoins([0, 1, 2], sizesOf([one, many, two], rows)),
    [0, 2],
  );
});
