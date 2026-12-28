import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import { readBoundTerm, type TermBinding } from "@/evaluator/join-bindings.ts";
import { getQueryVarName, isQueryVar } from "@/evaluator/scan-entry.ts";
import type { RdfTerm } from "@/parser/rdf-terms.ts";
import type { Triple } from "@/parser/sparql-parser.ts";
import { termKey } from "@/term/mod.ts";

/**
 * SolutionTerms tells which terms each variable has in the solutions that a block
 * is joined with. OPTIONAL, UNION and nested groups are evaluated on their own and
 * joined afterwards, so a quad with another term gives a row that this join drops.
 *
 * It may only narrow patterns whose rows all reach that join. A nested OPTIONAL is
 * not one: its left row stays when nothing matches, so a quad left out would give a
 * row that must not be there. It gets the terms of its own left side only.
 *
 * Prior art: passing the values of one side of a join into the other is sideways
 * information passing, here as the semijoin of Bernstein and Chiu.
 * @see {@link https://doi.org/10.1145/322234.322238 Bernstein and Chiu, "Using Semi-Joins to Solve Relational Queries," Journal of the ACM 28(1), 1981, pp. 25–40}
 */
export class SolutionTerms {
  private readonly found = new Map<string, Map<string, RdfTerm> | null>();

  /**
   * outer applies too, for a group whose rows all reach the join of another. A
   * variable with more than `most` terms counts as one that can have any.
   */
  public constructor(
    private readonly solutions: TermBinding[],
    private readonly outer: SolutionTerms | null,
    private readonly limits?: ExecutionLimits,
    private readonly most = Infinity,
  ) {}

  /** keysOf returns the terms that a variable can have by key, or null if any. */
  public keysOf(name: string): Map<string, RdfTerm> | null {
    let terms = this.found.get(name);
    if (terms === undefined) {
      terms = this.termsOf(name) ?? this.outer?.keysOf(name) ?? null;
      this.found.set(name, terms);
    }
    return terms;
  }

  /**
   * canNarrow tells whether the subject or the object of a pattern may have known
   * terms. It looks at one solution only, as most patterns are too short to need them.
   */
  public canNarrow({ subject, object }: Triple): boolean {
    return [subject, object].some(
      (term) => isQueryVar(term) && this.mayKnow(getQueryVarName(term)),
    );
  }

  private mayKnow(name: string): boolean {
    const { solutions } = this;
    return (
      solutions.length === 0 ||
      readBoundTerm(solutions[0], name) !== undefined ||
      this.outer?.mayKnow(name) === true
    );
  }

  /** termsOf lists the terms, or null if there are too many or a solution has none. */
  private termsOf(name: string): Map<string, RdfTerm> | null {
    const terms = new Map<string, RdfTerm>();
    for (const solution of this.solutions) {
      const term = readBoundTerm(solution, name);
      this.limits?.countReading(term);
      if (term === undefined) {
        return null;
      }
      terms.set(termKey(term), term);
      if (terms.size > this.most) {
        return null;
      }
    }
    return terms;
  }
}
