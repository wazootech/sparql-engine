import { existsMinus } from "@/evaluator/exists-minus.ts";
import { existsScope } from "@/evaluator/exists-scope.ts";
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

test("existsMinus leaves the outer solution out of its keys", () => {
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
  assert.equal(reads, 0);
});
