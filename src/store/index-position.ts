import type { RdfQuad } from "@/parser/rdf-terms.ts";

/**
 * indexPosition appends a quad to the bucket for the given term key.
 */
export function indexPosition(
  index: Map<string, RdfQuad[]>,
  key: string,
  quad: RdfQuad,
): void {
  const bucket = index.get(key);
  if (bucket) {
    bucket.push(quad);
  } else {
    index.set(key, [quad]);
  }
}

/**
 * unindexPosition removes a quad from the bucket for the given term key,
 * dropping the key once its bucket empties. `stored` is the instance the store
 * indexed, so buckets are searched by reference: rebuilding each candidate's key
 * would make removing many quads quadratic in far more than reference checks.
 */
export function unindexPosition(
  index: Map<string, RdfQuad[]>,
  key: string,
  stored: RdfQuad,
): void {
  const bucket = index.get(key);
  if (bucket === undefined) {
    return;
  }
  // Quads are often removed in the order they came, or soon after they came.
  const position = bucket[0] === stored ? 0 : bucket.lastIndexOf(stored);
  if (position >= 0) {
    bucket.splice(position, 1);
    if (bucket.length === 0) {
      index.delete(key);
    }
  }
}
