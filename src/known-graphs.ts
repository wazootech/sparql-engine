import type { RdfTerm } from "@/parser/rdf-terms.ts";
import { termKey } from "@/term/mod.ts";

/**
 * KnownGraphs remembers what the reads of one evaluation showed about which
 * graphs hold a quad, so that a graph is not looked up again.
 */
export class KnownGraphs {
  private readonly held = new Map<string, boolean>();
  private listed = false;

  /** note records whether a graph holds a quad. */
  public note(graph: RdfTerm, held: boolean): void {
    this.held.set(termKey(graph), held);
  }

  /** noteAll records every named graph of the dataset: no other holds a quad. */
  public noteAll(graphs: RdfTerm[]): void {
    for (const graph of graphs) {
      this.note(graph, true);
    }
    this.listed = true;
  }

  /** holds returns whether a named graph holds a quad, undefined if unknown. */
  public holds(graph: RdfTerm): boolean | undefined {
    return this.held.get(termKey(graph)) ?? (this.listed ? false : undefined);
  }
}
