import assert from "node:assert/strict";
import { test } from "node:test";
import { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import { extendSolution } from "@/evaluator/extend-solution.ts";
import { SolutionBlankNodes } from "@/evaluator/solution-blank-nodes.ts";
import { DataFactory } from "@/term/mod.ts";

const { literal, namedNode } = DataFactory;

test("SolutionBlankNodes gives each solution its own map, made once", () => {
  const blankNodes = new SolutionBlankNodes();
  const first = {};
  const second = {};
  assert.strictEqual(blankNodes.of(first), blankNodes.of(first));
  assert.notStrictEqual(blankNodes.of(first), blankNodes.of(second));
});

test("SolutionBlankNodes keeps a map only for a solution that has one", () => {
  const blankNodes = new SolutionBlankNodes();
  const used = {};
  const unused = {};
  const fromUsed = {};
  const fromUnused = {};
  const map = blankNodes.of(used);
  blankNodes.keep(used, fromUsed);
  blankNodes.keep(unused, fromUnused);
  assert.strictEqual(blankNodes.of(fromUsed), map);
  assert.strictEqual(blankNodes.of(fromUnused).size, 0);
  assert.notStrictEqual(blankNodes.of(fromUnused), blankNodes.of(unused));
});

test("extendSolution binds a new variable and hands on the solution's map", () => {
  const limits = new ExecutionLimits();
  const solution = { s: namedNode("urn:s") };
  const map = limits.blankNodes.of(solution);
  const extended = extendSolution(solution, "n", literal("1"), limits);
  assert.deepStrictEqual(Object.keys(extended), ["s", "n"]);
  assert.strictEqual(limits.blankNodes.of(extended), map);
  // An error or a bound variable leaves the solution as it was.
  assert.strictEqual(
    extendSolution(solution, "n", undefined, limits),
    solution,
  );
  assert.strictEqual(
    extendSolution(solution, "s", literal("2"), limits),
    solution,
  );
  // Without limits nothing is counted and nothing is handed on.
  assert.strictEqual(
    extendSolution(solution, "s", undefined, undefined),
    solution,
  );
  assert.deepStrictEqual(
    Object.keys(extendSolution(solution, "m", literal("3"), undefined)),
    ["s", "m"],
  );
});
