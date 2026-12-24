/**
 * unescapeLocalName removes the backslash of each `PN_LOCAL_ESC` in the local
 * part of a prefixed name, so `a\~b` becomes `a~b`. Percent escapes are part of
 * the IRI and stay as written. The lexer has already rejected a backslash
 * before any other character.
 */
export function unescapeLocalName(localName: string): string {
  if (!localName.includes("\\")) return localName;
  return localName.replace(/\\([_~.\-!$&'()*+,;=/?#@%])/g, "$1");
}
