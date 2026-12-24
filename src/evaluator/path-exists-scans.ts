import { type ExistsScan, wholeGraph } from "@/evaluator/exists-scan.ts";
import { npsExclusions } from "@/evaluator/path-nps-items.ts";
import type { PathElement } from "@/evaluator/path-types.ts";
import type { RdfTerm } from "@/parser/rdf-terms.ts";
import { sparqlTermToRdfTerm } from "@/term/mod.ts";

/** PathScanEnds is the fixed ends of a path, null for a variable, and its graph. */
export interface PathScanEnds {
  subject: RdfTerm | null;
  object: RdfTerm | null;
  graph: RdfTerm | null;
}

/** pathExistsScans returns the scans that evaluate a property path in EXISTS. */
export function pathExistsScans(
  path: PathElement,
  ends: PathScanEnds,
): ExistsScan[] {
  const { subject, object, graph } = ends;
  const scans: ExistsScan[] = [];
  if (matchesZeroSteps(path)) {
    const origin = subject ?? object;
    // Between two variables, a path of zero steps matches every node of the
    // graph (SPARQL 1.1 §18.4), so the scan can't be narrowed.
    if (origin === null) {
      return [wholeGraph(graph)];
    }
    // Inside a sequence, a fixed end must be a node of the graph, which any
    // quad that holds it shows (see needsGraphCheck).
    if (hasSequence(path)) {
      scans.push({ subject: origin, predicate: null, object: null, graph });
      scans.push({ subject: null, predicate: null, object: origin, graph });
    }
  }
  addStepScans(path, ends, scans);
  return scans;
}

/** matchesZeroSteps reports whether a path can connect a node to itself. */
export function matchesZeroSteps(path: PathElement): boolean {
  if ("termType" in path) {
    return false;
  }
  switch (path.pathType) {
    case "?":
    case "*":
      return true;
    case "!":
      return false;
    case "/":
      return path.items.every(matchesZeroSteps);
    default:
      return path.items.some(matchesZeroSteps);
  }
}

function hasSequence(path: PathElement): boolean {
  return (
    !("termType" in path) &&
    (path.pathType === "/" || path.items.some(hasSequence))
  );
}

/** addStepScans adds the edges each step reads, narrowed by a fixed end next to it. */
function addStepScans(
  path: PathElement,
  ends: PathScanEnds,
  scans: ExistsScan[],
): void {
  const { subject, object, graph } = ends;
  if ("termType" in path) {
    scans.push({ ...ends, predicate: sparqlTermToRdfTerm(path) });
    return;
  }
  const inverse: PathScanEnds = { subject: object, object: subject, graph };
  const last = path.items.length - 1;
  switch (path.pathType) {
    case "^":
      addStepScans(path.items[0], inverse, scans);
      return;
    case "/":
      path.items.forEach((item, index) => {
        const step: PathScanEnds = {
          subject: index === 0 ? subject : null,
          object: index === last ? object : null,
          graph,
        };
        addStepScans(item, step, scans);
      });
      return;
    case "!": {
      const { direct, hasInverse } = npsExclusions(path.items);
      if (direct.size > 0) {
        scans.push({ ...ends, predicate: null });
      }
      if (hasInverse) {
        scans.push({ ...inverse, predicate: null });
      }
      return;
    }
    case "|":
    case "?":
      for (const item of path.items) {
        addStepScans(item, ends, scans);
      }
      return;
    default:
      // The steps of a closure start and end at any node it reaches.
      for (const item of path.items) {
        addStepScans(item, { subject: null, object: null, graph }, scans);
      }
  }
}
