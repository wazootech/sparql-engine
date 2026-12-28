import assert from "node:assert/strict";
import { test } from "node:test";
import { connectedGroups } from "@/planner/pattern-groups.ts";

const names = (...patterns: string[]) =>
  patterns.map((text) => new Set(text.split("")));

test("connectedGroups follows variables through other patterns", () => {
  const patterns = names("ab", "cd", "ef", "bc");
  assert.deepEqual(connectedGroups(patterns, new Set()), [[], [2], [0, 1, 3]]);
});

test("connectedGroups puts everything connected with the rows first", () => {
  const patterns = names("ab", "cd", "ef");
  const groups = connectedGroups(
    patterns,
    new Set("ace".split("").slice(0, 2)),
  );
  assert.deepEqual(groups, [[0, 1], [2]]);
});

test("connectedGroups starts with an empty group when no pattern has the rows' variables", () => {
  assert.deepEqual(connectedGroups(names("ab"), new Set("x")), [[], [0]]);
});
