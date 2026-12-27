import { CountedKeys } from "@/evaluator/counted-keys.ts";
import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { RdfQuad, RdfTerm } from "@/parser/rdf-terms.ts";
import { PAIR_BYTES } from "@/evaluator/term-size.ts";
import { isMultisetPath } from "@/evaluator/path-types.ts";
import type { PathEntry, PathPair } from "@/evaluator/path-types.ts";
import type {
  PropertyPath,
  Term as SparqlTerm,
} from "@/parser/sparql-parser.ts";
import { graphNodesSync } from "@/evaluator/path-sync.ts";
import { pathStepsSync } from "@/evaluator/path-steps-sync.ts";
import type { SyncPathScan } from "@/evaluator/path-steps-sync.ts";
import { pathOrigin } from "@/evaluator/path-ends.ts";
import { hasQueryVar } from "@/evaluator/scan-entry.ts";
import { sparqlTermToRdfTerm, termKey } from "@/term/mod.ts";

/**
 * scanPathEntrySync resolves a property-path triple pattern over a
 * pre-materialized quad array (the EXISTS snapshot's graph scope) — the
 * synchronous counterpart to scanPathEntry. Pair semantics are identical:
 * pairs are deduplicated unless the path is multiset, and a constant
 * endpoint prunes the evaluation to that end.
 */
export function scanPathEntrySync(
  candidates: RdfQuad[],
  path: PropertyPath,
  subject: SparqlTerm,
  object: SparqlTerm,
  limits?: ExecutionLimits,
): PathEntry {
  const subjectConstant = !hasQueryVar(subject);
  const objectConstant = !hasQueryVar(object);
  const scan: SyncPathScan = {
    candidates,
    limits,
    origin: pathOrigin(subject, object),
  };
  const pairs: PathPair[] = [];
  const seen = new CountedKeys(limits);
  const allowDuplicates = isMultisetPath(path);
  const addPair = (s: RdfTerm, o: RdfTerm): void => {
    limits?.countBytes(PAIR_BYTES);
    if (allowDuplicates) {
      pairs.push({ subject: s, object: o });
    } else {
      const size = (limits?.termSize(s) ?? 0) + (limits?.termSize(o) ?? 0);
      if (seen.add(size, () => `${termKey(s)}\u0000${termKey(o)}`)) {
        pairs.push({ subject: s, object: o });
      }
    }
  };

  if (subjectConstant) {
    const from = sparqlTermToRdfTerm(subject);
    for (const target of pathStepsSync(scan, path, "forward", from, {
      near: true,
      far: objectConstant,
    })) {
      addPair(from, target);
    }
  } else if (objectConstant) {
    const to = sparqlTermToRdfTerm(object);
    for (const source of pathStepsSync(scan, path, "backward", to)) {
      addPair(source, to);
    }
  } else {
    // Both endpoints unbound: evaluate forward from every graph node. The
    // reflexive forms (? and *) include the (node, node) pair themselves.
    for (const node of graphNodesSync(candidates, limits)) {
      for (const target of pathStepsSync(scan, path, "forward", node)) {
        addPair(node, target);
      }
    }
  }

  return { subject, object, pairs };
}
