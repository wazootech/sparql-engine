/** PatternMatcher is a compiled pattern, ready to run on any number of texts. */
export interface PatternMatcher {
  /** test says whether the pattern matches anywhere in the text. */
  test(text: string): boolean;

  /**
   * replace replaces every match. The replacement may refer to the match (`$&`)
   * and to its groups (`$1`), as in JavaScript's `String.prototype.replace`.
   */
  replace(text: string, replacement: string): string;
}

/**
 * PatternCompiler prepares the pattern of a REGEX or REPLACE call. It returns
 * undefined for a malformed pattern or flag, which is an evaluation error: FILTER
 * drops the row. It throws to make the whole query fail with that error, such as
 * for a valid pattern it doesn't support. It is called once per row, so one that
 * is slow to compile should keep its results.
 */
export type PatternCompiler = (
  pattern: string,
  flags: string,
) => PatternMatcher | undefined;

/** compileJavaScriptPattern is the default: patterns are JavaScript regular expressions. */
export const compileJavaScriptPattern: PatternCompiler = (pattern, flags) => {
  try {
    const expression = new RegExp(pattern, flags);
    return {
      test: (text) => expression.test(text),
      replace: (text, replacement) =>
        text.replace(new RegExp(pattern, `${flags}g`), replacement),
    };
  } catch {
    return undefined;
  }
};
