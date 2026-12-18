import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { RdfQuad, RdfTerm } from "@/parser/rdf-terms.ts";
import type { PathElement } from "@/evaluator/path-types.ts";
import { alternativesSync, zeroOrOne } from "@/evaluator/path-branches.ts";
import { negatedSetSync } from "@/evaluator/path-negated-set.ts";
import { matchQuadsSync } from "@/evaluator/path-sync.ts";
import { sameRdfTerm } from "@/term/mod.ts";
import { oneOrMoreSync, zeroOrMoreSync } from "@/evaluator/path-closure.ts";
import { ANCHORED, needsGraphCheck } from "@/evaluator/path-ends.ts";
import type { PathEnds, PathOrigin } from "@/evaluator/path-ends.ts";
import { pathSequenceSync } from "@/evaluator/path-sequence.ts";

/**
 * SyncPathScan is what a path reads and what it may use: the quads of one graph
 * scope and the request's limits. Every node a path reaches, and the start of
 * each ? or *, counts as a row.
 */
export interface SyncPathScan {
  candidates: RdfQuad[];
  limits: ExecutionLimits | undefined;
  /** origin is the fixed term the scan starts from, if it has one. */
  origin?: PathOrigin;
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
  ends: PathEnds = ANCHORED,
): RdfTerm[] {
  if (
    needsGraphCheck(scan.origin, term, ends) &&
    !(scan.origin.inGraph ??= scan.candidates.some(
      (quad) =>
        sameRdfTerm(quad.subject, term) || sameRdfTerm(quad.object, term),
    ))
  ) {
    return [];
  }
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
        ends,
      );
    case "/":
      return pathSequenceSync(
        direction === "forward" ? path.items : path.items.slice().reverse(),
        term,
        ends,
        (item, node, itemEnds) =>
          pathStepsSync(scan, item, direction, node, itemEnds),
      );
    case "|":
      return alternativesSync(path.items, (item) =>
        pathStepsSync(scan, item, direction, term, ends),
      );
    case "?":
      scan.limits?.countRows(1);
      return zeroOrOne(
        term,
        pathStepsSync(scan, path.items[0], direction, term, ends),
      );
    case "*":
      // Zero-or-more: reflexive-transitive closure of the inner path.
      return zeroOrMoreSync(path.items[0], term, scan.limits, (item, node) =>
        pathStepsSync(scan, item, direction, node),
      );
    case "+":
      // One-or-more: transitive closure of the inner path.
      return oneOrMoreSync(path.items[0], term, scan.limits, (item, node) =>
        pathStepsSync(scan, item, direction, node),
      );
    case "!":
      return negatedSetSync(path.items, scan, term, direction === "forward");
    default:
      throw new Error(
        `Unsupported property path type: ${
          (path as { pathType: string }).pathType
        }`,
      );
  }
}
