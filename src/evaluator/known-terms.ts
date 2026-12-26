import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { ScanEntry, TermBinding } from "@/evaluator/join-bindings.ts";
import type { Position } from "@/evaluator/match-terms.ts";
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
  private readonly lists = new Map<string, Lists>();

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

  /** keysOf returns the terms that a variable can have by key, or null if any. */
  public keysOf(name: string): Map<string, RdfTerm> | null {
    return this.terms.get(name) ?? null;
  }

  /**
   * of returns the terms to look up for a variable, or null if it can have any, or
   * a triple term, which a store does not have to find. No triple has a literal as
   * its subject, so those are left out there.
   */
  public of(name: string, position: Position): RdfTerm[] | null {
    const keys = this.keysOf(name);
    if (keys === null) {
      return null;
    }
    let lists = this.lists.get(name);
    if (lists === undefined || lists.keys !== keys) {
      const all = [...keys.values()];
      lists = {
        keys,
        hasTripleTerm: all.some(({ termType }) => termType === "Quad"),
        subject: all.filter(({ termType }) => termType !== "Literal"),
        object: all,
      };
      this.lists.set(name, lists);
    }
    if (lists.hasTripleTerm) {
      return null;
    }
    return position === "subject" ? lists.subject : lists.object;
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

  private position(term: ScanEntry["subject"]): VariableTerms | null {
    if (!isQueryVar(term)) {
      return null;
    }
    const name = getQueryVarName(term);
    return { name, known: this.terms.get(name), found: new Map() };
  }
}

/** Lists are the terms of a variable, made from its keys once. */
interface Lists {
  readonly keys: Map<string, RdfTerm>;
  readonly hasTripleTerm: boolean;
  readonly subject: RdfTerm[];
  readonly object: RdfTerm[];
}

/** VariableTerms is a variable of a pattern, with its terms before and after. */
interface VariableTerms {
  readonly name: string;
  readonly known: Map<string, RdfTerm> | undefined;
  readonly found: Map<string, RdfTerm>;
}

function allows(position: VariableTerms | null, key: string | null): boolean {
  return position?.known === undefined || position.known.has(key!);
}
