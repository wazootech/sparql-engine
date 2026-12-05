import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { RdfQuad, RdfTerm } from "@/parser/rdf-terms.ts";
import type { PathElement } from "@/evaluator/path-types.ts";
import { npsEnds, npsExclusions } from "@/evaluator/path-nps-items.ts";
import { matchQuadsSync } from "@/evaluator/path-sync.ts";
import { CountedKeys } from "@/evaluator/counted-keys.ts";
import { sameRdfTerm } from "@/term/mod.ts";

/**
 * SyncPathScan is what a path reads and what it may use: the quads of one graph
 * scope and the request's limits. Every node a path reaches, and the start of
 * each ? or *, counts as a row.
 */
export interface SyncPathScan {
  candidates: RdfQuad[];
  limits: ExecutionLimits | undefined;
}

/**
 * pathStepsSync evaluates one step of a property path from a single anchor
 * term over a pre-materialized quad array — the synchronous counterpart to
 * pathSteps for the EXISTS hooks. In forward direction term is the path
 * subject and the result is the set of reachable objects; in backward
 * direction term is the path object and the result is the set of reachable
 * subjects. The closure operators (+, *, ?) and negated sets return a set
 * of terms, but / and | preserve multiplicity: a sequence is a join on the
 * middle node and an alternation is a union of multisets, so the same term
 * can appear once per distinct route. The semantics mirror the async
 * version exactly (inverse, sequence, alternative, zero-or-one, closures,
 * and negated property sets).
 */
export function pathStepsSync(
  scan: SyncPathScan,
  path: PathElement,
  direction: "forward" | "backward",
  term: RdfTerm,
): RdfTerm[] {
  // A plain IRI is a link path: forward matches outgoing edges, backward
  // matches incoming edges.
  if ("termType" in path) {
    const forward = direction === "forward";
    scan.limits?.countWork(scan.candidates.length);
    const quads = matchQuadsSync(
      scan.candidates,
      forward ? term : null,
      path,
      forward ? null : term,
    );
    scan.limits?.countRows(quads.length);
    return quads.map((q) => (forward ? q.object : q.subject));
  }

  switch (path.pathType) {
    case "^":
      // The inverse of a path runs the inner path in the opposite direction.
      return pathStepsSync(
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
          for (const end of pathStepsSync(scan, item, direction, node)) {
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
        for (const target of pathStepsSync(scan, item, direction, term)) {
          results.push(target);
        }
      }
      return results;
    }
    case "?": {
      // Zero-or-one: the anchor itself plus the inner path's targets.
      scan.limits?.countRows(1);
      const results: RdfTerm[] = [term];
      for (const target of pathStepsSync(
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
        for (const target of pathStepsSync(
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
        for (const target of pathStepsSync(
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
      scan.limits?.countWork(2 * scan.candidates.length);
      const results: RdfTerm[] = [];
      if (exclusions.direct.size > 0) {
        const quads = matchQuadsSync(
          scan.candidates,
          forward ? term : null,
          null,
          forward ? null : term,
        );
        npsEnds(
          quads,
          exclusions.direct,
          forward ? "object" : "subject",
          results,
        );
      }
      if (exclusions.hasInverse) {
        const quads = matchQuadsSync(
          scan.candidates,
          forward ? null : term,
          null,
          forward ? term : null,
        );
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
