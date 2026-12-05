import type { TermBinding } from "@/evaluator/join-bindings.ts";
import type { RdfBlankNode } from "@/parser/rdf-terms.ts";

/**
 * SolutionBlankNodes holds the BNODE(str) nodes of each solution of one
 * request. BNODE with the same string gives the same blank node within a
 * solution and a new one for every other solution (SPARQL 1.1 §17.4.2.9), so
 * the nodes belong to the solution, not to the query or the string. A request
 * keeps one instance, so nothing outlives it.
 */
export class SolutionBlankNodes {
  private readonly bySolution = new Map<
    TermBinding,
    Map<string, RdfBlankNode>
  >();

  /** of returns the BNODE(str) map of one solution, made on first use. */
  public of(solution: TermBinding): Map<string, RdfBlankNode> {
    let blankNodes = this.bySolution.get(solution);
    if (blankNodes === undefined) {
      blankNodes = new Map();
      this.bySolution.set(solution, blankNodes);
    }
    return blankNodes;
  }

  /**
   * keep gives a solution that BIND extended the map of the solution it came
   * from, so two BIND(BNODE("x")) of one solution agree.
   */
  public keep(from: TermBinding, to: TermBinding): void {
    const blankNodes = this.bySolution.get(from);
    if (blankNodes !== undefined) {
      this.bySolution.set(to, blankNodes);
    }
  }
}
