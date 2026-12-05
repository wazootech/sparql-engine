import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { RdfTerm } from "@/parser/rdf-terms.ts";
import type { PathElement } from "@/evaluator/path-types.ts";
import { CountedKeys } from "@/evaluator/counted-keys.ts";
import { sameRdfTerm } from "@/term/mod.ts";

/** ClosureStep returns the nodes the inner path reaches from a node in one step. */
export type ClosureStep<Result> = (item: PathElement, node: RdfTerm) => Result;

/**
 * zeroOrMore walks the reflexive-transitive closure of the inner path from a
 * term (the * operator): the term itself, then every node reached, each once.
 */
export async function zeroOrMore(
  item: PathElement,
  term: RdfTerm,
  limits: ExecutionLimits | undefined,
  step: ClosureStep<Promise<RdfTerm[]>>,
): Promise<RdfTerm[]> {
  limits?.countRows(1);
  const visited = new CountedKeys(limits);
  visited.addTerm(term);
  const results: RdfTerm[] = [term];
  // The loop also visits the terms that it adds.
  for (const current of results) {
    for (const target of await step(item, current)) {
      if (visited.addTerm(target)) {
        results.push(target);
      }
    }
  }
  return results;
}

/** zeroOrMoreSync is the synchronous counterpart of zeroOrMore. */
export function zeroOrMoreSync(
  item: PathElement,
  term: RdfTerm,
  limits: ExecutionLimits | undefined,
  step: ClosureStep<RdfTerm[]>,
): RdfTerm[] {
  limits?.countRows(1);
  const visited = new CountedKeys(limits);
  visited.addTerm(term);
  const results: RdfTerm[] = [term];
  for (const current of results) {
    for (const target of step(item, current)) {
      if (visited.addTerm(target)) {
        results.push(target);
      }
    }
  }
  return results;
}

/**
 * oneOrMore walks the transitive closure of the inner path from a term (the +
 * operator). The term is not reflexive for +, but in a cycle it is reachable
 * from itself, so when the walk returns to it it is emitted once and never
 * queued again, which keeps the walk finite.
 */
export async function oneOrMore(
  item: PathElement,
  term: RdfTerm,
  limits: ExecutionLimits | undefined,
  step: ClosureStep<Promise<RdfTerm[]>>,
): Promise<RdfTerm[]> {
  const reached = new ReachedNodes(term, limits);
  for (const current of reached.queue) {
    for (const target of await step(item, current)) {
      reached.add(target);
    }
  }
  return reached.results;
}

/** oneOrMoreSync is the synchronous counterpart of oneOrMore. */
export function oneOrMoreSync(
  item: PathElement,
  term: RdfTerm,
  limits: ExecutionLimits | undefined,
  step: ClosureStep<RdfTerm[]>,
): RdfTerm[] {
  const reached = new ReachedNodes(term, limits);
  for (const current of reached.queue) {
    for (const target of step(item, current)) {
      reached.add(target);
    }
  }
  return reached.results;
}

/** ReachedNodes keeps the results and the walk queue of a + closure. */
class ReachedNodes {
  readonly results: RdfTerm[] = [];
  readonly queue: RdfTerm[];
  private readonly visited: CountedKeys;
  private startEmitted = false;

  constructor(
    private readonly start: RdfTerm,
    limits: ExecutionLimits | undefined,
  ) {
    this.queue = [start];
    this.visited = new CountedKeys(limits);
  }

  /** add records a node the walk reached. */
  add(target: RdfTerm): void {
    if (sameRdfTerm(target, this.start)) {
      if (!this.startEmitted) {
        this.startEmitted = true;
        this.results.push(target);
      }
    } else if (this.visited.addTerm(target)) {
      this.results.push(target);
      this.queue.push(target);
    }
  }
}
