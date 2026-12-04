import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { PatternMatcher } from "@/evaluator/pattern-compiler.ts";

/** REFERENCE is a part of a replacement that stands for matched text. */
const REFERENCE = /\$[&<0-9]/g;

/** SURROUNDING_REFERENCE stands for the text around a match. */
const SURROUNDING_REFERENCE = /\$[`']/g;

/** LOOKAROUND is a group that can capture text outside the match. */
const LOOKAROUND = /\(\?<?[=!]/;

/**
 * copiedText returns a copy of a text put together from others, or cut from one.
 * A JavaScript engine can keep those others instead of the characters, which a
 * limited request does not count.
 */
export function copiedText(text: string, limits?: ExecutionLimits): string {
  return limits?.measures === true ? ` ${text}`.slice(1) : text;
}

/** countedText counts a text that an expression built and returns a copy. */
export function countedText(text: string, limits?: ExecutionLimits): string {
  limits?.countText(text.length);
  return copiedText(text, limits);
}

/**
 * countedReplace replaces every match in a text. The most the result can be
 * counts first.
 */
export function countedReplace(
  matcher: PatternMatcher,
  pattern: string,
  text: string,
  replacement: string,
  limits?: ExecutionLimits,
): string {
  if (limits?.measures === true) {
    const longest = (matches: number): number =>
      longestReplacement(matches, pattern, text, replacement);
    let length = longest(text.length + 1);
    if (!limits.fitsText(length)) {
      // Each match makes these two differ by one character.
      const marked = matcher.replace(text, "x").length;
      length = longest(marked - matcher.replace(text, "").length);
    }
    limits.countText(length);
  }
  return copiedText(matcher.replace(text, replacement), limits);
}

/** longestReplacement returns the most characters a replacement can give. */
function longestReplacement(
  matches: number,
  pattern: string,
  text: string,
  replacement: string,
): number {
  const references = replacement.match(REFERENCE)?.length ?? 0;
  const surrounding = replacement.match(SURROUNDING_REFERENCE)?.length ?? 0;
  // Matches do not overlap, so together they are at most the text.
  const repeated = LOOKAROUND.test(pattern)
    ? references + surrounding
    : surrounding;
  return (
    text.length +
    matches * replacement.length +
    references * text.length +
    repeated * matches * text.length
  );
}
