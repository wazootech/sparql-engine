import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import {
  type Lookup,
  openLookup,
  type PatternConstants,
} from "@/evaluator/match-terms.ts";
import type { RdfQuad, RdfSource } from "@/parser/rdf-terms.ts";
import type { PausableSource } from "@/store/quad-event-source.ts";

/** Waiting is the caller that waits for quads. */
interface Waiting {
  resolve(): void;
  reject(error: unknown): void;
}

/**
 * StreamScan reads a stream step by step, so that a join can stop once it knows
 * enough, and otherwise read on without reading anything twice. A stream that
 * can't pause is closed at the first stop, and read again in full after that.
 */
export class StreamScan {
  /** quads are those read so far. */
  public quads: RdfQuad[] = [];
  /** done tells whether the stream has no more. */
  public done = false;
  /** declined tells that the store does not want to do this lookup. */
  public declined = false;
  /** onPage is called after each page of quads. */
  public onPage: (() => void) | null = null;

  private most = 0;
  private stream: PausableSource | null = null;
  private waiting: Waiting | null = null;
  private reading: Promise<void> | null = null;
  private failure: { error: unknown } | null = null;

  /** onAbort closes the stream even if another read of the join never ends. */
  private readonly onAbort = (): void => this.close();

  public constructor(
    private readonly store: RdfSource<RdfQuad>,
    private readonly constants: PatternConstants,
    private readonly lookup: Lookup | null,
    private readonly page: number,
    private readonly limits?: ExecutionLimits,
  ) {}

  /**
   * readTo reads until there are `most` quads, or no more. Callers that ask while it
   * reads share that read.
   */
  public readTo(most: number): Promise<void> {
    if (this.done || this.quads.length >= most) {
      return Promise.resolve();
    }
    if (this.waiting !== null && this.reading !== null) {
      this.most = Math.max(this.most, most);
      return this.reading;
    }
    this.reading = new Promise<void>((resolve, reject) => {
      if (this.failure !== null) {
        reject(this.failure.error);
        return;
      }
      this.most = most;
      this.waiting = { resolve, reject };
      if (this.stream !== null) {
        this.stream.resume?.();
      } else {
        if (this.quads.length > 0) {
          // It could not pause before, so it can't now.
          this.quads = [];
          this.most = Number.POSITIVE_INFINITY;
        }
        this.start();
      }
    });
    return this.reading;
  }

  /** close stops reading. */
  public close(): void {
    const { stream } = this;
    this.stream = null;
    this.limits?.signal?.removeEventListener("abort", this.onAbort);
    if (!this.done) {
      stream?.destroy?.();
    }
  }

  private start(): void {
    this.limits?.countScan();
    const { subject, predicate, object, graph } = this.constants;
    const opened =
      this.lookup === null
        ? this.store.match(subject, predicate, object, graph)
        : openLookup(this.store, this.constants, this.lookup);
    if (opened === null) {
      this.declined = this.done = true;
      this.settle()?.resolve();
      return;
    }
    const stream = opened as unknown as PausableSource;
    this.stream = stream;
    this.limits?.signal?.addEventListener("abort", this.onAbort);
    stream.on("data", (quad: RdfQuad) => {
      if (this.stream !== stream) {
        return;
      }
      try {
        this.limits?.countScannedQuad(quad);
      } catch (error) {
        this.fail(error);
        this.close();
        return;
      }
      this.quads.push(quad);
      if (this.quads.length >= this.most) {
        this.stop(stream);
      } else if (this.quads.length % this.page === 0) {
        this.onPage?.();
      }
    });
    stream.on("end", () => {
      if (this.stream === stream) {
        this.done = true;
        this.settle()?.resolve();
      }
    });
    stream.on("error", (error: Error) => {
      if (this.stream === stream) {
        this.fail(error);
      }
    });
  }

  private stop(stream: PausableSource): void {
    if (stream.pause !== undefined && stream.resume !== undefined) {
      stream.pause();
    } else {
      this.close();
    }
    this.settle()?.resolve();
  }

  private fail(error: unknown): void {
    this.failure = { error };
    this.settle()?.reject(error);
  }

  private settle(): Waiting | null {
    const { waiting } = this;
    this.waiting = null;
    return waiting;
  }
}
