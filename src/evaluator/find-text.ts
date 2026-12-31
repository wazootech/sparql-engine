/** SHORT_SEARCH is the most comparisons that indexOf may need in one search. */
const SHORT_SEARCH = 1_000_000;

/**
 * findText returns where `needle` first occurs in `text`, or -1. It gives the
 * answer of `text.indexOf(needle)`, but its time grows with the two lengths
 * added, where that of indexOf can grow with the lengths multiplied.
 */
export function findText(text: string, needle: string): number {
  if (
    needle.length > text.length ||
    needle.length * text.length <= SHORT_SEARCH
  ) {
    return text.indexOf(needle);
  }
  const borders = borderLengths(needle);
  let matched = 0;
  for (let index = 0; index < text.length; index++) {
    matched = extend(needle, borders, matched, text.charCodeAt(index));
    if (matched === needle.length) {
      return index - matched + 1;
    }
  }
  return -1;
}

/**
 * borderLengths returns, for each start of `needle`, the length of the longest
 * shorter start that it also ends with (the table of Knuth, Morris and Pratt).
 */
function borderLengths(needle: string): Int32Array {
  const borders = new Int32Array(needle.length);
  for (let index = 1; index < needle.length; index++) {
    borders[index] = extend(
      needle,
      borders,
      borders[index - 1],
      needle.charCodeAt(index),
    );
  }
  return borders;
}

/** extend returns how much of `needle` matches after one more code unit. */
function extend(
  needle: string,
  borders: Int32Array,
  matched: number,
  unit: number,
): number {
  while (matched > 0 && needle.charCodeAt(matched) !== unit) {
    matched = borders[matched - 1];
  }
  return needle.charCodeAt(matched) === unit ? matched + 1 : matched;
}
