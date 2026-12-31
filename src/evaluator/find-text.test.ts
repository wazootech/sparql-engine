import assert from "node:assert/strict";
import { test } from "node:test";
import { findText } from "@/evaluator/find-text.ts";

/** Long enough that findText doesn't leave the search to indexOf. */
const LONG = 3_000;

test("findText agrees with indexOf on repetitive text", () => {
  let seed = 7;
  const random = (below: number) => {
    seed = (seed * 48_271) % 2_147_483_647;
    return seed % below;
  };
  const letters = (length: number) =>
    Array.from({ length }, () => (random(12) === 0 ? "b" : "a")).join("");
  let found = 0;
  for (let round = 0; round < 200; round++) {
    const text = letters(LONG);
    const start = random(LONG - 1_000);
    const part = text.slice(start, start + 400 + random(500));
    const needle = round % 2 === 0 ? part : `${part}${letters(40)}`;
    assert.equal(findText(text, needle), text.indexOf(needle));
    found += text.includes(needle) ? 1 : 0;
  }
  assert.ok(found >= 100 && found < 200);
});

test("findText finds the first of several matches, and one at each end", () => {
  const needle = `${"ab".repeat(300)}c`;
  const filler = "ab".repeat(LONG);
  assert.equal(findText(`${needle}${filler}${needle}`, needle), 0);
  assert.equal(findText(`${filler}${needle}`, needle), filler.length);
  assert.equal(findText(filler, needle), -1);
});

test("findText handles empty and too long needles", () => {
  assert.equal(findText("abc", ""), 0);
  assert.equal(findText("", ""), 0);
  assert.equal(findText("abc", "abcd"), -1);
});

test("findText stays fast on text that is slow for indexOf", () => {
  const half = "a".repeat(100_000);
  const started = performance.now();
  assert.equal(findText("a".repeat(1_000_000), `${half}b${half}`), -1);
  // indexOf takes about ten seconds here.
  assert.ok(performance.now() - started < 2_000);
});
