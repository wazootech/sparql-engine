import { countCodePoints, sliceCodePoints } from "@/evaluator/code-points.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

/** TEXTS include pairs of surrogates and halves of one. */
const TEXTS = ["", "abc", "a\u{1f600}b\u{1f601}", "\ud83d", "a\ude00b\ud83d"];

test("countCodePoints - counts as Array.from does", () => {
  for (const text of TEXTS) {
    assert.equal(countCodePoints(text), Array.from(text).length);
  }
});

test("sliceCodePoints - cuts as slicing the code points does", () => {
  for (const text of TEXTS) {
    for (let from = 0; from < 6; from++) {
      for (const to of [-1, 0, 1, 2, 3, 6, Infinity, Number.NaN]) {
        const expected = Array.from(text)
          .slice(from, Math.max(from, to || 0))
          .join("");
        assert.equal(sliceCodePoints(text, from, to), expected);
      }
    }
  }
});
