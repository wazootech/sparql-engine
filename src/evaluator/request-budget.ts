import { checkAborted } from "@/evaluator/abort.ts";
import { SparqlLimitError } from "@/sparql-limit-error.ts";

/**
 * WORK_PER_CHECK is how many units of work (rows built or compared) pass
 * between two looks at the clock.
 */
export const WORK_PER_CHECK = 4096;

/**
 * maxRows also limits the bytes a request keeps, the work it does and the text
 * one expression builds. Each limit is a fixed amount, so that a small maxRows
 * counts rows alone, plus an amount for every row.
 */
const BYTES = { fixed: 1 << 20, perRow: 640 };
const WORK = { fixed: 1_000_000, perRow: 1000 };
const TEXT = { fixed: 1 << 16, perRow: 10 };

/** TEXTS_PER_EXPRESSION is how many of the longest texts one may hold. */
const TEXTS_PER_EXPRESSION = 4;

/** ExecutionLimitsOptions sets the limits of one request; each is optional. */
export interface ExecutionLimitsOptions {
  /** maxRows is the most rows the request may produce (see SparqlRequest). */
  maxRows?: number;

  /** timeoutMs is how long the request may run, from now. */
  timeoutMs?: number;

  /**
   * defaultTimeoutMs is how long the request may run when timeoutMs is not
   * given. It is checked the same way, but is not a limit the caller set.
   */
  defaultTimeoutMs?: number;

  /** signal stops the request when it is aborted. */
  signal?: AbortSignal;
}

/**
 * RequestBudget holds the limits of one request and how much of each it has
 * used. ExecutionLimits says what each thing a request does takes from it.
 */
export class RequestBudget {
  /** isSet tells whether the caller set a limit, and not only a signal. */
  public readonly isSet: boolean;

  /** measures tells whether sizes count; without maxRows nobody reads them. */
  public readonly measures: boolean;

  private readonly maxRows: number;
  private readonly maxBytes: number;
  private readonly maxWork: number;
  private readonly maxText: number;
  private readonly timeoutMs: number;
  private readonly startedAt: number;
  /** signal is aborted when the request times out or is cancelled. */
  public readonly signal: AbortSignal | undefined;
  private rows = 0;
  private bytes = 0;
  private work = 0;
  private text = 0;
  private nextCheck = WORK_PER_CHECK;
  private exceeded = false;

  public constructor(options: ExecutionLimitsOptions = {}) {
    const maxRows = options.maxRows ?? Number.POSITIVE_INFINITY;
    if (!(maxRows >= 0)) {
      throw new RangeError("maxRows must be zero or a positive number");
    }
    this.maxRows = maxRows;
    this.measures = maxRows !== Number.POSITIVE_INFINITY;
    this.maxBytes = BYTES.fixed + BYTES.perRow * maxRows;
    this.maxWork = WORK.fixed + WORK.perRow * maxRows;
    this.maxText = TEXT.fixed + TEXT.perRow * maxRows;
    this.timeoutMs =
      options.timeoutMs ?? options.defaultTimeoutMs ?? Number.POSITIVE_INFINITY;
    this.isSet =
      options.maxRows !== undefined || options.timeoutMs !== undefined;
    this.startedAt = performance.now();
    this.signal = options.signal;
  }

  /** countRows records rows, whatever their size. */
  public countRows(count: number): void {
    this.rows += count;
    if (this.rows > this.maxRows) {
      this.exceed();
    }
    this.countWork(count);
  }

  /** rowsBuilt returns how many rows the request has built so far. */
  public rowsBuilt(): number {
    return this.rows;
  }

  /** countBytes records memory that the request keeps. */
  public countBytes(count: number): void {
    this.bytes += count;
    if (this.bytes > this.maxBytes) {
      this.exceed();
    }
  }

  /** countWork records work, and looks at the clock and the signal at times. */
  public countWork(units: number): void {
    this.work += units;
    if (this.work >= this.nextCheck) {
      this.nextCheck = this.work + WORK_PER_CHECK;
      if (this.work > this.maxWork) {
        this.exceed();
      }
      this.check();
    }
  }

  /**
   * countText records text that an expression is about to build. It counts until
   * endText, because an expression can hold all of its parts at once.
   */
  public countText(length: number): void {
    this.text += length;
    if (
      !this.fitsText(length) ||
      this.text > this.maxText * TEXTS_PER_EXPRESSION
    ) {
      this.exceed();
    }
    this.countWork(length / 16);
  }

  /** startText starts an expression; endText takes what it returns. */
  public startText(): number {
    return this.text;
  }

  /** endText ends an expression and returns how much text it built. */
  public endText(start: number): number {
    const built = this.text - start;
    this.text = start;
    return built;
  }

  /** fitsText tells whether a text of that length is within the limit. */
  public fitsText(length: number): boolean {
    return length <= this.maxText;
  }

  /**
   * check throws when the request must stop. It keeps throwing once a limit is
   * reached, so a handler that hides errors (SILENT) calls it first.
   */
  public check(): void {
    if (this.exceeded) {
      this.exceed();
    }
    checkAborted(this.signal);
    if (
      this.timeoutMs !== Number.POSITIVE_INFINITY &&
      performance.now() - this.startedAt >= this.timeoutMs
    ) {
      throw new SparqlLimitError("time", this.timeoutMs);
    }
  }

  private exceed(): never {
    this.exceeded = true;
    throw new SparqlLimitError("rows", this.maxRows);
  }
}
