import * as fc from "fast-check";

const iri = fc.constantFrom(":a", ":b", ":c", ":d");

/** Shorthand holds generators of SPARQL 1.2 reifier and annotation syntax. */
interface Shorthand {
  term: string;
  annotated: string;
  part: string;
}

/**
 * statementOf generates one triple with zero to three annotation parts, nested
 * too. Each reifier comes from the clauses given: named, bare or left out.
 */
function statementOf(
  reifier: fc.Arbitrary<string>,
  blockReifier: fc.Arbitrary<string>,
): fc.Arbitrary<string> {
  const { annotated, term } = fc.letrec<Shorthand>((tie) => ({
    term: fc.oneof(
      { maxDepth: 2 },
      iri,
      fc
        .tuple(tie("term"), iri, tie("term"), reifier)
        .map(([s, p, o, r]) => `<< ${s} ${p} ${o} ${r} >>`),
    ),
    // A predicate and an object with its annotation, as in a property list.
    annotated: fc
      .tuple(
        iri,
        tie("term"),
        fc.array(tie("part"), { maxLength: 3, depthIdentifier: "parts" }),
      )
      .map(([p, o, parts]) => `${p} ${o} ${parts.join(" ")}`),
    part: fc.oneof(
      { maxDepth: 2, depthIdentifier: "parts" },
      iri.map((name) => `~ ${name}`),
      fc
        .tuple(
          blockReifier,
          fc.array(tie("annotated"), { minLength: 1, maxLength: 2 }),
        )
        .map(([r, list]) => `${r} {| ${list.join(" ; ")} |}`),
      blockReifier,
    ),
  }));
  return fc
    .tuple(term, fc.array(annotated, { minLength: 1, maxLength: 2 }))
    .map(([subject, list]) => `${subject} ${list.join(" ; ")}`);
}

const named = iri.map((name) => `~ ${name}`);

/** statement generates named, bare and unnamed reifiers. */
export const statement: fc.Arbitrary<string> = statementOf(
  fc.oneof(fc.constant(""), named),
  fc.oneof(fc.constant(""), fc.constant("~"), named),
);

/** namedStatement names every reifier, as a DELETE template needs. */
export const namedStatement: fc.Arbitrary<string> = statementOf(named, named);
