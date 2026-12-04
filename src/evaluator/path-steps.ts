import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { RdfQuad, RdfSource, RdfTerm } from "@/parser/rdf-terms.ts";
import type { PathElement } from "@/evaluator/path-types.ts";
import { npsEnds, npsExclusions } from "@/evaluator/path-nps-items.ts";
import { matchQuads } from "@/quad-store.ts";
import { CountedKeys } from "@/evaluator/counted-keys.ts";
import { sameRdfTerm } from "@/term/mod.ts";

/**
 * PathScan is what a path reads and what it may use: a store and the request's
 * limits. Every node a path reaches, and the start of each ? or *, counts as a
 * row.
 */
export interface PathScan {
  store: RdfSource<RdfQuad>;
  limits: ExecutionLimits | undefined;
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
): Promise<RdfTerm[]> {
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
      );
    case "/": {
      const items =
        direction === "forward" ? path.items : path.items.slice().reverse();
      let current = [term];
      for (const item of items) {
        const next: RdfTerm[] = [];
        for (const node of current) {
          for (const end of await pathSteps(scan, item, direction, node)) {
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
    case "|": {
      // Alternation is a union of multisets: both branches can yield the
      // same term, and each yield is a separate route, so branch results
      // are concatenated, not deduplicated.
      const results: RdfTerm[] = [];
      for (const item of path.items) {
        for (const target of await pathSteps(scan, item, direction, term)) {
          results.push(target);
        }
      }
      return results;
    }
    case "?": {
      // Zero-or-one: the anchor itself plus the inner path's targets.
      scan.limits?.countRows(1);
      const results: RdfTerm[] = [term];
      for (const target of await pathSteps(
        scan,
        path.items[0],
        direction,
        term,
      )) {
        if (!sameRdfTerm(target, term)) {
          results.push(target);
        }
      }
      return results;
    }
    case "*": {
      // Zero-or-more: reflexive-transitive closure of the inner path.
      scan.limits?.countRows(1);
      const results: RdfTerm[] = [term];
      const visited = new CountedKeys(scan.limits);
      visited.addTerm(term);
      const queue: RdfTerm[] = [term];
      for (const current of queue) {
        for (const target of await pathSteps(
          scan,
          path.items[0],
          direction,
          current,
        )) {
          if (visited.addTerm(target)) {
            results.push(target);
            queue.push(target);
          }
        }
      }
      return results;
    }
    case "+": {
      // One-or-more: transitive closure of the inner path. The start term is
      // not reflexive for +, but in a cycle it IS reachable from itself via
      // one or more steps, so when the walk returns to it it is emitted once
      // (and never re-queued, keeping the traversal finite).
      const results: RdfTerm[] = [];
      const visited = new CountedKeys(scan.limits);
      const queue: RdfTerm[] = [term];
      let startEmitted = false;
      // The loop also visits the terms that it adds.
      for (const current of queue) {
        for (const target of await pathSteps(
          scan,
          path.items[0],
          direction,
          current,
        )) {
          if (sameRdfTerm(target, term)) {
            if (!startEmitted) {
              startEmitted = true;
              results.push(target);
            }
            continue;
          }
          if (visited.addTerm(target)) {
            results.push(target);
            queue.push(target);
          }
        }
      }
      return results;
    }
    case "!": {
      // A negated property set is the union of its forward and inverse halves,
      // so one end reached by both appears twice (SPARQL 1.1 §18.2.2.1).
      const exclusions = npsExclusions(path.items, scan.limits);
      const forward = direction === "forward";
      const results: RdfTerm[] = [];
      if (exclusions.direct.size > 0) {
        const quads = await edgesAt(scan, term, null, forward);
        npsEnds(
          quads,
          exclusions.direct,
          forward ? "object" : "subject",
          results,
        );
      }
      if (exclusions.hasInverse) {
        const quads = await edgesAt(scan, term, null, !forward);
        npsEnds(
          quads,
          exclusions.inverse,
          forward ? "subject" : "object",
          results,
        );
      }
      scan.limits?.countRows(results.length);
      return results;
    }
    default:
      throw new Error(
        `Unsupported property path type: ${
          (path as { pathType: string }).pathType
        }`,
      );
  }
}

/** edgesAt reads the edges that leave a node, or those that reach it. */
function edgesAt(
  { store, limits }: PathScan,
  node: RdfTerm,
  predicate: RdfTerm | null,
  leaving: boolean,
): Promise<RdfQuad[]> {
  return leaving
    ? matchQuads(store, node, predicate, null, null, limits)
    : matchQuads(store, null, predicate, node, null, limits);
}
