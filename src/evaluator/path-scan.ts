import { CountedKeys } from "@/evaluator/counted-keys.ts";
import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { RdfQuad, RdfSource, RdfTerm } from "@/parser/rdf-terms.ts";
import { PAIR_BYTES } from "@/evaluator/term-size.ts";
import { graphNodesSync } from "@/evaluator/path-sync.ts";
import { isMultisetPath } from "@/evaluator/path-types.ts";
import type { PathEntry, PathPair } from "@/evaluator/path-types.ts";
import type {
  PropertyPath,
  Term as SparqlTerm,
} from "@/parser/sparql-parser.ts";
import { buildQuadIndex, matchQuads } from "@/quad-store.ts";
import { pathSteps } from "@/evaluator/path-steps.ts";
import type { PathScan } from "@/evaluator/path-steps.ts";
import { pathOrigin } from "@/evaluator/path-ends.ts";
import { hasQueryVar } from "@/evaluator/scan-entry.ts";
import { sparqlTermToRdfTerm, termKey } from "@/term/mod.ts";

/**
 * scanPathEntry resolves a property-path triple pattern and pre-computes the
 * pairs (subject, object) the path connects. When one endpoint is a constant
 * the path is evaluated from that end (forward from a constant subject,
 * backward from a constant object); when both are variables the full pair
 * set is computed from every graph node. Pair sets are deduplicated unless the
 * path is multiset, matching SPARQL's path semantics (each pair appears once
 * regardless of how many routes connect it unless the operator is multiset).
 *
 * Prior art: anchoring the walk at a constant endpoint (instead of
 * exploring every node) computes only the reachable set from the bound
 * end — the standard directed-evaluation optimization for reachability
 * queries. {@link https://doi.org/10.1007/978-3-319-25007-6_1 Kostylev et al., "SPARQL with Property Paths," ISWC 2015, LNCS 9366, pp. 3–18} (see also pathSteps)
 */
export async function scanPathEntry(
  store: RdfSource<RdfQuad>,
  path: PropertyPath,
  subject: SparqlTerm,
  object: SparqlTerm,
  limits?: ExecutionLimits,
): Promise<PathEntry> {
  const subjectConstant = !hasQueryVar(subject);
  const objectConstant = !hasQueryVar(object);
  const scan: PathScan = { store, limits, origin: pathOrigin(subject, object) };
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
    for (const target of await pathSteps(scan, path, "forward", from, {
      near: true,
      far: objectConstant,
    })) {
      addPair(from, target);
    }
  } else if (objectConstant) {
    const to = sparqlTermToRdfTerm(object);
    for (const source of await pathSteps(scan, path, "backward", to)) {
      addPair(source, to);
    }
  } else {
    // Both endpoints unbound: evaluate forward from every graph node. The
    // reflexive forms (? and *) include the (node, node) pair themselves.
    // A step from each node would be a request each on a remote store, so the
    // walks use the quads that this read gave.
    const quads = await matchQuads(store, null, null, null, null, limits);
    scan.known = buildQuadIndex(quads);
    for (const node of graphNodesSync(quads, limits)) {
      for (const target of await pathSteps(scan, path, "forward", node)) {
        addPair(node, target);
      }
    }
  }

  return { subject, object, pairs };
}
