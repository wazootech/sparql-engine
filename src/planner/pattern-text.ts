import type { TriplePredicate } from "@/parser/ast.ts";
import { term } from "@/serialize/turtle-term.ts";

/** patternText writes one position of a pattern as SPARQL does. */
export function patternText(value: TriplePredicate): string {
  if ("pathType" in value) {
    const operator = value.pathType;
    const children = value.items.map((item) =>
      "pathType" in item ? "(" + patternText(item) + ")" : patternText(item),
    );
    if (operator === "|" || operator === "/") return children.join(operator);
    if (operator === "!" || operator === "^") return operator + children[0];
    return children[0] + operator;
  }
  if (value.termType === "Variable") return "?" + value.value;
  if (value.termType === "Quad")
    return (
      "<<( " +
      [value.subject, value.predicate, value.object]
        .map(patternText)
        .join(" ") +
      " )>>"
    );
  return term(value, new Map());
}
