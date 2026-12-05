import type { RdfTerm } from "@/parser/rdf-terms.ts";
import type { PathElement } from "@/evaluator/path-types.ts";
import { sequenceEnds } from "@/evaluator/path-ends.ts";
import type { PathEnds } from "@/evaluator/path-ends.ts";

/** SequenceStep evaluates one item of a sequence from one node. */
export type SequenceStep<Result> = (
  item: PathElement,
  node: RdfTerm,
  ends: PathEnds,
) => Result;

/**
 * pathSequence evaluates a sequence path, its items already in walking order,
 * as a join on the node between each pair of steps. It keeps one result per
 * route, so a term reached two ways appears twice.
 */
export async function pathSequence(
  items: PathElement[],
  term: RdfTerm,
  ends: PathEnds,
  step: SequenceStep<Promise<RdfTerm[]>>,
): Promise<RdfTerm[]> {
  let current = [term];
  for (const [index, item] of items.entries()) {
    const itemEnds = sequenceEnds(ends, index, items.length);
    const next: RdfTerm[] = [];
    for (const node of current) {
      for (const end of await step(item, node, itemEnds)) {
        next.push(end);
      }
    }
    current = next;
    if (current.length === 0) {
      break;
    }
  }
  return current;
}

/** pathSequenceSync is the synchronous counterpart of pathSequence. */
export function pathSequenceSync(
  items: PathElement[],
  term: RdfTerm,
  ends: PathEnds,
  step: SequenceStep<RdfTerm[]>,
): RdfTerm[] {
  let current = [term];
  for (const [index, item] of items.entries()) {
    const itemEnds = sequenceEnds(ends, index, items.length);
    const next: RdfTerm[] = [];
    for (const node of current) {
      for (const end of step(item, node, itemEnds)) {
        next.push(end);
      }
    }
    current = next;
    if (current.length === 0) {
      break;
    }
  }
  return current;
}
