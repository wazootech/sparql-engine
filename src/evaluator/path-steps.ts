import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { RdfQuad, RdfSource, RdfTerm } from "@/parser/rdf-terms.ts";
import type { PathElement } from "@/evaluator/path-types.ts";
import { alternatives, zeroOrOne } from "@/evaluator/path-branches.ts";
import { negatedSet } from "@/evaluator/path-negated-set.ts";
import { matchQuads, probeQuadIndex } from "@/quad-store.ts";
import type { QuadIndex } from "@/quad-store.ts";
import { oneOrMore, zeroOrMore } from "@/evaluator/path-closure.ts";
import { ANCHORED, needsGraphCheck } from "@/evaluator/path-ends.ts";
import type { PathEnds, PathOrigin } from "@/evaluator/path-ends.ts";
import { pathSequence } from "@/evaluator/path-sequence.ts";

/**
 * PathScan is what a path reads and what it may use: a store and the request's
 * limits. Every node a path reaches, and the start of each ? or *, counts as a
 * row.
 */
export interface PathScan {
  store: RdfSource<RdfQuad>;
  limits: ExecutionLimits | undefined;
  /** origin is the fixed term the scan starts from, if it has one. */
  origin?: PathOrigin;
  /** known is every quad in scope, once read. No step then asks the store. */
  known?: QuadIndex;
}

/**
 * pathSteps evaluates one step of a property path from a single anchor term.
 * In forward direction term is the path subject and the result is the set of
 * reachable objects; in backward direction term is the path object and the
 * result is the set of reachable subjects. The closure operators (+, *, ?)
 * return a set of terms. A negated set gives one term per matching edge, and /
 * and | preserve multiplicity too: a sequence is a join on the middle node and
 * an alternation is a union of multisets, so a term appears once per route.
 *
 * Prior art: the semantics are the W3C property-path semantics (SPARQL
 * 1.1 §9.1), formalized by Kostylev et al.; the closures for the * and +
 * operators are breadth-first traversals over the anchored node (CLRS
 * §22.2).
 * @see {@link https://doi.org/10.1007/978-3-319-25007-6_1 Kostylev et al., "SPARQL with Property Paths," ISWC 2015, LNCS 9366, pp. 3–18}
 * @see {@link https://www.w3.org/TR/sparql11-query/ Harris & Seaborne (eds.), "SPARQL 1.1 Query Language," W3C Recommendation, 2013}
 * @see Cormen, Leiserson, Rivest & Stein, "Introduction to Algorithms," 3rd ed., MIT Press, 2009, §22.2 (breadth-first search)
 */
export async function pathSteps(
  scan: PathScan,
  path: PathElement,
  direction: "forward" | "backward",
  term: RdfTerm,
  ends: PathEnds = ANCHORED,
): Promise<RdfTerm[]> {
  if (
    needsGraphCheck(scan.origin, term, ends) &&
    !(scan.origin.inGraph ??= await holdsNode(scan, term))
  ) {
    return [];
  }
  // A plain IRI is a link path: forward matches outgoing edges, backward
  // matches incoming edges.
  if ("termType" in path) {
    const forward = direction === "forward";
    const quads = await edgesAt(scan, term, path, forward);
    scan.limits?.countRows(quads.length);
    return quads.map((q) => (forward ? q.object : q.subject));
  }

  switch (path.pathType) {
    case "^":
      // The inverse of a path runs the inner path in the opposite direction.
      return pathSteps(
        scan,
        path.items[0],
        direction === "forward" ? "backward" : "forward",
        term,
        ends,
      );
    case "/":
      return pathSequence(
        direction === "forward" ? path.items : path.items.slice().reverse(),
        term,
        ends,
        (item, node, itemEnds) =>
          pathSteps(scan, item, direction, node, itemEnds),
      );
    case "|":
      return alternatives(path.items, (item) =>
        pathSteps(scan, item, direction, term, ends),
      );
    case "?":
      scan.limits?.countRows(1);
      return zeroOrOne(
        term,
        await pathSteps(scan, path.items[0], direction, term, ends),
      );
    case "*":
      // Zero-or-more: reflexive-transitive closure of the inner path.
      return zeroOrMore(path.items[0], term, scan.limits, (item, node) =>
        pathSteps(scan, item, direction, node),
      );
    case "+":
      // One-or-more: transitive closure of the inner path.
      return oneOrMore(path.items[0], term, scan.limits, (item, node) =>
        pathSteps(scan, item, direction, node),
      );
    case "!":
      return negatedSet(
        path.items,
        scan.limits,
        direction === "forward",
        (leaving) => edgesAt(scan, term, null, leaving),
      );
    default:
      throw new Error(
        `Unsupported property path type: ${
          (path as { pathType: string }).pathType
        }`,
      );
  }
}

/** holdsNode reports whether a node is the subject or object of an edge. */
async function holdsNode(scan: PathScan, node: RdfTerm): Promise<boolean> {
  return (
    (await edgesAt(scan, node, null, true)).length > 0 ||
    (await edgesAt(scan, node, null, false)).length > 0
  );
}

/** edgesAt finds the edges that leave a node, or those that reach it. */
async function edgesAt(
  { store, limits, known }: PathScan,
  node: RdfTerm,
  predicate: RdfTerm | null,
  leaving: boolean,
): Promise<RdfQuad[]> {
  if (known) {
    const [subject, object] = leaving ? [node, null] : [null, node];
    const { quads } = known;
    return probeQuadIndex(known, quads, subject, predicate, object, limits);
  }
  return leaving
    ? matchQuads(store, node, predicate, null, null, limits)
    : matchQuads(store, null, predicate, node, null, limits);
}
