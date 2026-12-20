import type { PathElement } from "@/parser/ast.ts";
import type { RdfTerm } from "@/parser/rdf-terms.ts";
import { sameRdfTerm } from "@/term/mod.ts";

/** alternatives appends each branch in order, keeping one end per route. */
export async function alternatives(
  items: PathElement[],
  step: (item: PathElement) => Promise<RdfTerm[]>,
): Promise<RdfTerm[]> {
  const results: RdfTerm[] = [];
  for (const item of items) {
    for (const target of await step(item)) results.push(target);
  }
  return results;
}

/** alternativesSync evaluates the same union over an EXISTS snapshot. */
export function alternativesSync(
  items: PathElement[],
  step: (item: PathElement) => RdfTerm[],
): RdfTerm[] {
  const results: RdfTerm[] = [];
  for (const item of items) {
    for (const target of step(item)) results.push(target);
  }
  return results;
}

/** zeroOrOne includes the start once, even if the inner path returns to it. */
export function zeroOrOne(term: RdfTerm, targets: RdfTerm[]): RdfTerm[] {
  const results = [term];
  for (const target of targets) {
    if (!sameRdfTerm(target, term)) results.push(target);
  }
  return results;
}
