/** codePointLength returns how many code units the one at an index takes. */
function codePointLength(text: string, index: number): number {
  return (text.codePointAt(index) ?? 0) > 0xffff ? 2 : 1;
}

/** countCodePoints returns the length of a text in code points, as STRLEN does. */
export function countCodePoints(text: string): number {
  let count = 0;
  for (let index = 0; index < text.length; count++) {
    index += codePointLength(text, index);
  }
  return count;
}

/** sliceCodePoints is String.prototype.slice with positions in code points. */
export function sliceCodePoints(
  text: string,
  from: number,
  to: number,
): string {
  if (to <= from) {
    return "";
  }
  let position = 0;
  let index = 0;
  while (index < text.length && position < from) {
    index += codePointLength(text, index);
    position++;
  }
  const start = index;
  while (index < text.length && position < to) {
    index += codePointLength(text, index);
    position++;
  }
  return text.slice(start, index);
}
