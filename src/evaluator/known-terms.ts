import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { ScanEntry, TermBinding } from "@/evaluator/join-bindings.ts";
import { getQueryVarName, isQueryVar } from "@/evaluator/scan-entry.ts";
import type { RdfQuad, RdfTerm } from "@/parser/rdf-terms.ts";
import { termKey } from "@/term/mod.ts";

/**
 * KnownTerms holds, for each variable of a block, the terms that it can still have.
 * Each pattern that was read leaves only the terms it has for its variables. Unlike
 * a join it builds no solutions, so it takes about the work of reading the quads
 * once more, however many solutions they make.
 */
export class KnownTerms {
  private readonly terms = new Map<string, Map<string, RdfTerm>>();

  public constructor(
    bindings: TermBinding[],
    private readonly limits?: ExecutionLimits,
  ) {
    const names = bindings.length === 0 ? [] : Object.keys(bindings[0]);
    for (const name of names) {
      const found = new Map<string, RdfTerm>();
      let bound = true;
      for (const binding of bindings) {
        const term = binding[name];
        limits?.countReading(term);
        if (term === undefined) {
          bound = false;
          break;
        }
        found.set(termKey(term), term);
      }
      // A variable that some solution leaves open can have any term.
      if (bound) {
        this.terms.set(name, found);
      }
    }
  }

  /** of returns the terms that a variable can have, or null if any. */
  public of(name: string): RdfTerm[] | null {
    const found = this.terms.get(name);
    return found === undefined ? null : [...found.values()];
  }

  /** covers tells whether a variable has all the terms that another can have. */
  public covers(name: string, other: string): boolean {
    const terms = this.terms.get(name);
    const others = this.terms.get(other);
    if (terms === undefined || others === undefined) {
      return false;
    }
    if (terms === others) {
      return true;
    }
    if (others.size > terms.size) {
      return false;
    }
    for (const key of others.keys()) {
      if (!terms.has(key)) {
        return false;
      }
    }
    return true;
  }

  /**
   * narrow leaves out the quads of an entry with a term that its variable can't
   * have, and lists the variables of which it ruled out a term.
   */
  public narrow(entry: ScanEntry): { entry: ScanEntry; ruledOut: string[] } {
    if (entry.reifies || entry.tripleTermObject) {
      return { entry, ruledOut: [] };
    }
    const subject = this.position(entry.subject);
    const predicate = this.position(entry.predicate);
    const object = this.position(entry.object);
    const candidates: RdfQuad[] = [];
    for (const quad of entry.candidates) {
      this.limits?.countReading(quad.object);
      const keys = [
        subject && termKey(quad.subject),
        predicate && termKey(quad.predicate),
        object && termKey(quad.object),
      ];
      if (
        allows(subject, keys[0]) &&
        allows(predicate, keys[1]) &&
        allows(object, keys[2])
      ) {
        subject?.found.set(keys[0]!, quad.subject);
        predicate?.found.set(keys[1]!, quad.predicate);
        object?.found.set(keys[2]!, quad.object);
        candidates.push(quad);
      }
    }
    this.limits?.check();
    const ruledOut: string[] = [];
    for (const position of [subject, predicate, object]) {
      if (position !== null) {
        const { name, known, found } = position;
        if (known === undefined || found.size < known.size) {
          this.terms.set(name, found);
          ruledOut.push(name);
        }
      }
    }
    return { entry: { ...entry, candidates }, ruledOut };
  }

  private position(term: ScanEntry["subject"]): Position | null {
    if (!isQueryVar(term)) {
      return null;
    }
    const name = getQueryVarName(term);
    return { name, known: this.terms.get(name), found: new Map() };
  }
}

/** Position is a variable of a pattern, with its terms before and after. */
interface Position {
  readonly name: string;
  readonly known: Map<string, RdfTerm> | undefined;
  readonly found: Map<string, RdfTerm>;
}

function allows(position: Position | null, key: string | null): boolean {
  return position?.known === undefined || position.known.has(key!);
}
