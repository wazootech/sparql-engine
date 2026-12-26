import type { Term, Triple } from "@/parser/ast.ts";

/** addVariables adds the variables of a term, with blank nodes and a triple term's. */
export function addVariables(value: Term, names: Set<string>): void {
  if (value.termType === "Variable") names.add(value.value);
  if (value.termType === "BlankNode") names.add("_:" + value.value);
  if (value.termType === "Quad") {
    addVariables(value.subject, names);
    addVariables(value.predicate, names);
    addVariables(value.object, names);
  }
}

/**
 * readsWholeGraph tells whether a scan has no fixed term to look up. A blank node
 * matches anything, and scanEntry checks a triple term only after reading.
 */
export function readsWholeGraph({
  subject,
  predicate,
  object,
}: Triple): boolean {
  return (
    !("pathType" in predicate) &&
    matchesAny(subject) &&
    matchesAny(predicate) &&
    (matchesAny(object) || object.termType === "Quad")
  );
}

function matchesAny(value: Term): boolean {
  return value.termType === "Variable" || value.termType === "BlankNode";
}
