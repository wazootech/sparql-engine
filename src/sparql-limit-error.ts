/**
 * SparqlLimitKind names the limit that stopped a request: `rows` for
 * `maxRows`, `time` for `timeoutMs`.
 */
export type SparqlLimitKind = "rows" | "time";

/**
 * SparqlLimitError is the error a request rejects with when it reaches one of
 * its execution limits. The query itself is valid: with a higher limit, or
 * less data, the same request can succeed.
 */
export class SparqlLimitError extends Error {
  override readonly name = "SparqlLimitError";

  /** errorKind tags the error so callers can dispatch without instanceof. */
  readonly errorKind = "sparql-limit" as const;

  /** kind is the limit that was reached. */
  readonly kind: SparqlLimitKind;

  /** limit is the value that was set: a row count, or milliseconds. */
  readonly limit: number;

  public constructor(kind: SparqlLimitKind, limit: number) {
    super(
      kind === "time"
        ? "SPARQL query timed out"
        : `SPARQL query exceeded the limit of ${limit} rows`,
    );
    this.kind = kind;
    this.limit = limit;
  }
}
