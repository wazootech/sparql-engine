// The characters the IRIREF rule of SPARQL and Turtle excludes.
// oxlint-disable-next-line no-control-regex -- these are the characters rejected
const EXCLUDED_CHARACTER = /[\u0000-\u0020<>"{}|\\^`]/;

/**
 * hasExcludedCharacter reports whether a text contains a character that cannot
 * be written in an `<IRIREF>`: U+0000 to U+0020 and `<`, `>`, `"`, `{`, `}`,
 * `|`, `\`, `^` and a backtick. Other spaces, such as U+00A0, are allowed:
 * RFC 3987 lists them in `ucschar`.
 */
export function hasExcludedCharacter(iri: string): boolean {
  return EXCLUDED_CHARACTER.test(iri);
}
