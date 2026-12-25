import type { BgpState } from "@/evaluator/evaluate-group.ts";
import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import { readBoundTerm, type TermBinding } from "@/evaluator/join-bindings.ts";
import type { RdfTerm } from "@/parser/rdf-terms.ts";
import type { Triple } from "@/parser/sparql-parser.ts";
import { termKey } from "@/term/mod.ts";

/**
 * MAX_KNOWN_SUBJECTS is the most subjects that a pattern is read for one by one.
 * Each is a match() of its own, which on D1 is at least one query, so with more
 * of them one read for any subject is the better choice.
 */
export const MAX_KNOWN_SUBJECTS = 128;

/**
 * KnownSubjects tells which subjects can matter to a group that is evaluated on
 * its own and then joined with solutions found before it, as OPTIONAL and UNION
 * are. A row with another subject is compatible with none of those solutions, so
 * the group need not find it.
 *
 * It may only narrow patterns whose rows all reach that join. A nested OPTIONAL
 * is not one: its left row stays when nothing matches, so a match left out would
 * give a row that must not be there. It gets the subjects of its own left side.
 *
 * Prior art: passing the bindings of one side of a join into the other is
 * sideways information passing, here as the semi-join of Bernstein & Chiu.
 * @see {@link https://doi.org/10.1145/322234.322238 Bernstein & Chiu, "Using Semi-Joins to Solve Relational Queries," JACM 28(1), 1981, pp. 25–40}
 */
export class KnownSubjects {
  private readonly found = new Map<string, RdfTerm[] | null>();

  /** outer applies too, for a group whose rows all reach the join of another. */
  public constructor(
    private readonly solutions: TermBinding[],
    private readonly outer: KnownSubjects | null,
  ) {}

  /** of returns every subject a variable can have, or null if any or too many. */
  public of(name: string, limits?: ExecutionLimits): RdfTerm[] | null {
    let subjects = this.found.get(name);
    if (subjects === undefined) {
      subjects = subjectsIn(this.solutions, name, limits);
      this.found.set(name, subjects);
    }
    if (subjects !== null || this.outer === null) {
      return subjects;
    }
    return this.outer.of(name, limits);
  }
}

/** subjectsIn lists the terms that the variable has, if every solution binds it. */
function subjectsIn(
  solutions: TermBinding[],
  name: string,
  limits?: ExecutionLimits,
): RdfTerm[] | null {
  const subjects = new Map<string, RdfTerm>();
  for (const solution of solutions) {
    const term = readBoundTerm(solution, name);
    limits?.countReading(term);
    // A store may still hold a triple term as a subject from an earlier version,
    // but does not have to find triples by one.
    if (term === undefined || term.termType === "Quad") {
      return null;
    }
    if (term.termType === "Literal") {
      continue; // No triple has a literal as its subject.
    }
    subjects.set(termKey(term), term);
    if (subjects.size > MAX_KNOWN_SUBJECTS) {
      return null;
    }
  }
  return [...subjects.values()];
}

/**
 * subjectsToRead returns the subjects to read a pattern for, or null to read it
 * for any subject. It asks the store whether many small reads are cheap (see
 * ReadsNarrowlyHook), but only when there is something to read.
 */
export async function subjectsToRead(
  state: BgpState,
  { subject, object }: Triple,
  known: KnownSubjects | null,
  limits?: ExecutionLimits,
): Promise<RdfTerm[] | null> {
  if (
    known === null ||
    subject.termType !== "Variable" ||
    object.termType === "Quad"
  ) {
    return null;
  }
  const subjects = known.of(subject.value, limits);
  if (subjects === null || subjects.length === 0) {
    return subjects;
  }
  if (!(await state.evaluator.storeReadsNarrowly())) {
    return null;
  }
  const allowed = limits?.takeSubjectReads(subjects.length) ?? true;
  return allowed ? subjects : null;
}
