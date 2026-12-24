import type { RecordTerm } from "./compare.ts";

/** Colors gives each blank node a color; nodes of one color look alike. */
type Colors = ReadonlyMap<string, string>;

/** render writes a term with colors for blank nodes, and marks one of them. */
function render(term: RecordTerm, colors: Colors, marked?: string): unknown {
  if (term.termType === "BlankNode") {
    return { blank: colors.get(term.value), marked: term.value === marked };
  }
  if (term.termType !== "Quad") return term;
  return [term.subject, term.predicate, term.object].map((part) =>
    part === undefined ? null : render(part, colors, marked),
  );
}

function renderAll(
  records: RecordTerm[][],
  colors: Colors,
  marked?: string,
): string[] {
  return records.map((record) =>
    JSON.stringify(record.map((term) => render(term, colors, marked))),
  );
}

function blankNodes(term: RecordTerm): string[] {
  if (term.termType === "BlankNode") return [term.value];
  if (term.termType !== "Quad") return [];
  return [term.subject, term.predicate, term.object].flatMap((part) =>
    part === undefined ? [] : blankNodes(part),
  );
}

/** rename makes the blank nodes of two graphs distinct. */
function rename(term: RecordTerm, prefix: string): RecordTerm {
  if (term.termType === "BlankNode") {
    return { ...term, value: prefix + term.value };
  }
  if (term.termType !== "Quad") return term;
  const part = (inner: RecordTerm | undefined) =>
    inner === undefined ? undefined : rename(inner, prefix);
  return {
    ...term,
    subject: part(term.subject),
    predicate: part(term.predicate),
    object: part(term.object),
  } as RecordTerm;
}

/** refine splits colors by the records each blank node is in, until stable. */
function refine(
  uses: ReadonlyMap<string, RecordTerm[][]>,
  start: Colors,
): Colors {
  let colors = start;
  for (;;) {
    const signatures = new Map<string, string>();
    for (const [label, records] of uses) {
      const context = renderAll(records, colors, label).sort();
      signatures.set(label, JSON.stringify([colors.get(label), context]));
    }
    const distinct = [...new Set(signatures.values())].sort();
    const ids = new Map(distinct.map((text, index) => [text, `c${index}`]));
    const next = new Map(
      [...signatures].map(([label, text]) => [label, ids.get(text) ?? ""]),
    );
    if (distinct.length === new Set(colors.values()).size) return next;
    colors = next;
  }
}

/**
 * isIsomorphic decides whether two multisets of records are equal up to the
 * names of blank nodes. Where blank nodes look alike, it tries each pairing, so
 * a symmetric graph is never called different by mistake.
 */
export function isIsomorphic(a: RecordTerm[][], b: RecordTerm[][]): boolean {
  if (a.length !== b.length) return false;
  const left = a.map((record) => record.map((term) => rename(term, "a")));
  const right = b.map((record) => record.map((term) => rename(term, "b")));
  const uses = new Map<string, RecordTerm[][]>();
  for (const record of [...left, ...right]) {
    for (const label of new Set(record.flatMap(blankNodes))) {
      uses.set(label, [...(uses.get(label) ?? []), record]);
    }
  }
  const search = (start: Colors, depth: number): boolean => {
    const colors = refine(uses, start);
    const text = (records: RecordTerm[][]) =>
      renderAll(records, colors).sort().join("\n");
    if (text(left) !== text(right)) return false;
    const groups = new Map<string, string[]>();
    for (const [label, color] of colors) {
      groups.set(color, [...(groups.get(color) ?? []), label]);
    }
    const tied = [...groups.values()].find((group) => group.length > 2);
    if (tied === undefined) return true;
    const first = tied.find((label) => label.startsWith("a"));
    return tied
      .filter((label) => first !== undefined && label.startsWith("b"))
      .some((label) =>
        search(
          new Map([...colors, [first!, `p${depth}`], [label, `p${depth}`]]),
          depth + 1,
        ),
      );
  };
  return search(new Map([...uses.keys()].map((label) => [label, ""])), 0);
}
