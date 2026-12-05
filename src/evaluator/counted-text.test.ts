import { countedReplace } from "@/evaluator/counted-text.ts";
import { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import { compileJavaScriptPattern } from "@/evaluator/pattern-compiler.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

/** CASES are replacements whose result can be longer than the text. */
const CASES: [pattern: string, text: string, replacement: string][] = [
  ["a", "banana", "xyz"],
  ["", "banana", "--"],
  ["n", "banana", "[$&]"],
  ["(a)(n)", "banana", "$2$1$1"],
  ["n", "banana", "$'"],
  ["n", "banana", "$`"],
  ["n(?=(.*))", "banana", "$1"],
  ["(?<=(.*))n", "banana", "$1$1"],
  ["(?<x>an)", "banana", "$<x>$<x>"],
  ["z", "banana", "long enough"],
  ["a", "banana", "$$"],
];

for (const [pattern, text, replacement] of CASES) {
  test(`countedReplace - counts all that /${pattern}/ can give`, () => {
    const matcher = compileJavaScriptPattern(pattern, "");
    assert.ok(matcher);
    const limits = new ExecutionLimits({ maxRows: 1 });
    const start = limits.startText();
    const result = countedReplace(matcher, pattern, text, replacement, limits);
    assert.equal(result, matcher.replace(text, replacement));
    assert.ok(limits.endText(start) >= result.length);
  });
}
