import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { PathElement, PropertyPath } from "@/parser/ast.ts";
import type { RdfQuad, RdfTerm } from "@/parser/rdf-terms.ts";

/** NpsExclusions lists IRIs excluded from a negated property set, by direction. */
export type NpsExclusions = {
  direct: Set<string>;
  inverse: Set<string>;
  hasInverse: boolean;
};

/**
 * isNestedPath reports whether a negated-set item is a nested path rather than
 * a plain predicate IRI. The `type` discriminant is read through a widened
 * view: scriptc cannot narrow a union with `in`, and asserting an item into the
 * arm it is not aborts the native build.
 */
function isNestedPath(item: PathElement): item is PropertyPath {
  return (item as { type?: string }).type === "path";
}

/** EXCLUSION_WORK is the work of adding an IRI to a set. */
const EXCLUSION_WORK = 8;

function walkNpsItems(
  pathItems: PathElement[],
  direct: Set<string>,
  inverse: Set<string>,
  state: { hasInverse: boolean },
  limits?: ExecutionLimits,
): void {
  for (const item of pathItems) {
    limits?.countWork(EXCLUSION_WORK);
    // The two arms are read by discriminant, never by assertion: an item that
    // is a plain IRI must not be stored into the path arm (or the reverse).
    if (!isNestedPath(item)) {
      direct.add(item.value);
      continue;
    }
    if (item.pathType === "|") {
      walkNpsItems(item.items, direct, inverse, state, limits);
    } else if (item.pathType === "^") {
      const invItem = item.items[0];
      if (invItem !== undefined && !isNestedPath(invItem)) {
        inverse.add(invItem.value);
        state.hasInverse = true;
      }
    }
  }
}

/** lastItems and lastExclusions are those of the last call, for the next one. */
let lastItems: PathElement[] | null = null;
let lastExclusions: NpsExclusions | null = null;

/**
 * npsExclusions returns the predicate IRIs that a negated property set excludes
 * in each direction. A path asks for them at every node it reaches, so it keeps
 * the last ones.
 */
export function npsExclusions(
  items: PathElement[],
  limits?: ExecutionLimits,
): NpsExclusions {
  if (lastExclusions !== null && lastItems === items) {
    return lastExclusions;
  }
  const exclusions = collectNpsExclusions(items, limits);
  lastItems = items;
  lastExclusions = exclusions;
  return exclusions;
}

/**
 * collectNpsExclusions walks negated property-set path items and records
 * excluded predicate IRIs for forward and inverse directions.
 */
function collectNpsExclusions(
  items: PathElement[],
  limits?: ExecutionLimits,
): NpsExclusions {
  const direct = new Set<string>();
  const inverse = new Set<string>();
  const state = { hasInverse: false };
  walkNpsItems(items, direct, inverse, state, limits);
  return { direct, inverse, hasInverse: state.hasInverse };
}

// See docs/05-testing.md for the Comunica version.
/**
 * npsEnds lists the far end of every edge a negated property set keeps in one
 * direction: parallel edges give their end once each, as in Comunica.
 */
export function npsEnds(
  quads: RdfQuad[],
  excluded: Set<string>,
  end: "subject" | "object",
  ends: RdfTerm[],
): void {
  for (const quad of quads) {
    if (!excluded.has(quad.predicate.value)) {
      ends.push(end === "subject" ? quad.subject : quad.object);
    }
  }
}
