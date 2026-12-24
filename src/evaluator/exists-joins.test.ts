import { existsJoin, existsMinus } from "@/evaluator/exists-joins.ts";
import { existsScope } from "@/evaluator/exists-scope.ts";
import { innerJoin } from "@/evaluator/join.ts";
import type { TermBinding } from "@/evaluator/join-bindings.ts";
import { minus } from "@/evaluator/minus.ts";
import { buildQuadIndex } from "@/quad-store.ts";
import { DataFactory } from "@/term/mod.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

const { defaultGraph, namedNode } = DataFactory;
const iri = (name: string) => namedNode(`http://e/${name}`);

/** rows makes 100 solutions, and leaves ?y out of every tenth. */
function rows(outer: TermBinding, start: number): TermBinding[] {
  return Array.from({ length: 100 }, (_, index) => {
    const row: TermBinding = { ...outer, z: iri(`z${(start + index) % 97}`) };
    if (index % 10 !== 0) {
      row.y = iri(`y${start + index}`);
    }
    return row;
  });
}

function scopeFor(solution: TermBinding) {
  const snapshot = { quads: [], index: buildQuadIndex([]) };
  const scope = existsScope(snapshot, defaultGraph(), undefined, undefined);
  return { ...scope, solution };
}

test("existsMinus gives the rows of minus for large sides", () => {
  const outer = { x: iri("a") };
  const [left, right] = [rows(outer, 0), rows(outer, 50)];
  const kept = existsMinus(left, right, scopeFor(outer));
  assert.ok(kept.length > 0 && kept.length < left.length);
  assert.deepEqual(kept, [...minus(left, right)]);
});

test("existsMinus removes every row when only the outer solution is shared", () => {
  const outer = { x: iri("a") };
  const left = rows(outer, 0);
  const right = rows(outer, 0).map(() => ({ ...outer, other: iri("o") }));
  assert.deepEqual(existsMinus(left, right, scopeFor(outer)), []);
});

test("existsMinus removes nothing when the sides share no variable", () => {
  const left = rows({}, 0);
  const right = rows({}, 0).map(() => ({ other: iri("o") }));
  assert.deepEqual(existsMinus(left, right, scopeFor({})), left);
});

test("existsJoin gives the rows of innerJoin for large sides", () => {
  const outer = { x: iri("a") };
  const right = rows(outer, 50).map((row) => ({ ...row, other: iri("o") }));
  const left = rows(outer, 0);
  const joined = existsJoin(left, right, scopeFor(outer));
  assert.ok(joined.length > 0);
  assert.deepEqual(joined, [...innerJoin(left, right)]);
});

test("existsJoin pairs every row when only the outer solution is shared", () => {
  const outer = { x: iri("a") };
  const right = rows(outer, 0).map(() => ({ ...outer, other: iri("o") }));
  const joined = existsJoin(rows(outer, 0), right, scopeFor(outer));
  assert.equal(joined.length, 10_000);
});

test("large joins leave the outer solution out of their keys", () => {
  let reads = 0;
  const term = iri("a");
  Object.defineProperty(term, "value", {
    get: () => {
      reads++;
      return "http://e/a";
    },
  });
  const outer = { x: term };
  const full = (start: number) =>
    rows(outer, start).filter((row) => row.y !== undefined);
  existsMinus(full(0), full(50), scopeFor(outer));
  existsJoin(full(0), full(50), scopeFor(outer));
  assert.equal(reads, 0);
});
