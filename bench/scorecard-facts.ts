/** Fact is a subject, predicate and object, and the graph if it is named. */
export type Fact = [string, string, string, string?];

/** each calls build for 0 up to count and joins the facts it returns. */
export function each(count: number, build: (index: number) => Fact[]): Fact[] {
  return Array.from({ length: count }, (_, index) => build(index)).flat();
}
