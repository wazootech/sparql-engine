/**
 * QuadLimitError is the error a parse stops with when a document holds more
 * quads than `maxQuads` allows. The document itself may be valid.
 */
export class QuadLimitError extends Error {
  override readonly name = "QuadLimitError";

  /** errorKind tags the error so callers can dispatch without instanceof. */
  readonly errorKind = "quad-limit" as const;

  /** limit is the most quads that the caller allowed. */
  readonly limit: number;

  public constructor(limit: number) {
    super(`The document has more than ${limit} quads`);
    this.limit = limit;
  }
}
