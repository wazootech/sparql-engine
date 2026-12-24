import { isIsomorphic } from "./isomorphism.ts";
import type { CanonicalTerm } from "@/term/mod.ts";

export type { CanonicalTerm };

/**
 * RecordTerm is one slot of a compared record: a term, or the name of the
 * variable that the next slot binds. The Variable type keeps a name distinct
 * from every term value.
 */
export type RecordTerm =
  CanonicalTerm | { termType: "Variable"; value: string };

/**
 * selectRecord turns a SELECT binding into a record for isomorphicMultiset:
 * each bound variable's name, then its value, sorted by name.
 */
export function selectRecord(
  binding: Record<string, CanonicalTerm>,
): RecordTerm[] {
  return Object.keys(binding)
    .sort()
    .flatMap((name) => [{ termType: "Variable", value: name }, binding[name]]);
}

/** multisetEqual ignores order but preserves the number of occurrences. */
export function multisetEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const counts = new Map<string, number>();
  for (const item of a) counts.set(item, (counts.get(item) ?? 0) + 1);
  for (const item of b) {
    const remaining = counts.get(item);
    if (remaining === undefined || remaining === 0) return false;
    counts.set(item, remaining - 1);
  }
  return true;
}

/**
 * canonicalizeBnodes assigns labels by iteratively refining each blank node's
 * signature from its positions and the surrounding terms (Weisfeiler-Lehman).
 */
export function canonicalizeBnodes(records: RecordTerm[][]): string[] {
  const labels = new Set<string>();
  const visit = (term: RecordTerm): void => {
    if (term.termType === "BlankNode") labels.add(term.value);
    else if (term.termType === "Quad") {
      if (term.subject) visit(term.subject);
      if (term.predicate) visit(term.predicate);
      if (term.object) visit(term.object);
    }
  };
  for (const record of records) for (const term of record) visit(term);

  const renderValue = (
    term: RecordTerm,
    map: Map<string, string>,
  ): Record<string, unknown> => {
    if (term.termType === "BlankNode") {
      return { termType: "BlankNode", value: map.get(term.value) ?? "_" };
    }
    if (term.termType === "Quad") {
      return {
        termType: "Quad",
        value: "",
        subject: term.subject ? renderValue(term.subject, map) : undefined,
        predicate: term.predicate
          ? renderValue(term.predicate, map)
          : undefined,
        object: term.object ? renderValue(term.object, map) : undefined,
      };
    }
    return term;
  };
  const render = (term: RecordTerm, map: Map<string, string>): string =>
    JSON.stringify(renderValue(term, map));

  const refersTo = (term: RecordTerm, label: string): boolean => {
    if (term.termType === "BlankNode") return term.value === label;
    if (term.termType === "Quad") {
      return (
        (term.subject !== undefined && refersTo(term.subject, label)) ||
        (term.predicate !== undefined && refersTo(term.predicate, label)) ||
        (term.object !== undefined && refersTo(term.object, label))
      );
    }
    return false;
  };

  let current = new Map<string, string>();
  for (const label of labels) current.set(label, "s0");
  for (let round = 0; round <= labels.size + 1; round++) {
    const signature = new Map<string, string>();
    for (const label of labels) {
      const contexts: string[] = [];
      for (const record of records) {
        for (let slot = 0; slot < record.length; slot++) {
          if (refersTo(record[slot], label)) {
            const others = record
              .filter((_, index) => index !== slot)
              .map((term) => render(term, current));
            contexts.push(JSON.stringify([slot, ...others]));
          }
        }
      }
      contexts.sort();
      signature.set(label, JSON.stringify(contexts));
    }
    const distinct = [...new Set(signature.values())].sort();
    const idOf = new Map(distinct.map((text, index) => [text, `s${index}`]));
    current = new Map(
      [...labels].map((label) => [label, idOf.get(signature.get(label)!)!]),
    );
  }

  const ordered = [...labels].sort((a, b) => {
    const aId = current.get(a)!;
    const bId = current.get(b)!;
    if (aId !== bId) return aId < bId ? -1 : 1;
    return a < b ? -1 : 1;
  });
  const canonical = new Map<string, string>();
  ordered.forEach((label, index) => canonical.set(label, `_:${index}`));

  return records.map((record) =>
    record.map((term) => render(term, canonical)).join("\u0000"),
  );
}

/** isomorphicMultiset compares unordered records up to blank-node renaming. */
export function isomorphicMultiset(
  a: RecordTerm[][],
  b: RecordTerm[][],
): boolean {
  if (a.length !== b.length) return false;
  // Equal labels prove it. Different ones may only mean blank nodes look alike.
  return (
    multisetEqual(canonicalizeBnodes(a), canonicalizeBnodes(b)) ||
    isIsomorphic(a, b)
  );
}

/**
 * bindingRecord renders a binding as a deterministic, sorted string.
 */
export function bindingRecord(record: Record<string, CanonicalTerm>): string {
  return JSON.stringify(
    Object.keys(record)
      .sort()
      .map((name) => [name, record[name]]),
  );
}
