import type { NextRead } from "@/evaluator/next-read.ts";
import type { RdfQuad } from "@/parser/rdf-terms.ts";

/** FinishedRead is what a read of a pattern gave, or null if it has to go on. */
export interface FinishedRead {
  readonly index: number;
  readonly candidates: RdfQuad[] | null;
}

/**
 * RunningReads keeps the reads of a block that a store has not answered yet, one
 * for each pattern at most. The block plans again whenever one of them gives a page
 * or ends, so no read holds up another.
 */
export class RunningReads {
  /** pages is how many pages the reads that waited for each other took so far. */
  public pages = 0;

  private readonly running = new Map<number, NextRead>();
  private finished: FinishedRead[] = [];
  private readonly errors: unknown[] = [];
  private isDue = false;
  private wake: (() => void) | null = null;

  /** of is the running read of a pattern, if any. */
  public of(index: number): NextRead | null {
    return this.running.get(index) ?? null;
  }

  /** start keeps a read that begins now, and calls back at each page. */
  public start(
    next: NextRead,
    read: (onPage: () => void) => Promise<RdfQuad[] | null>,
  ): void {
    const { index } = next;
    let pages = this.pages;
    const onPage = (): void => {
      pages++;
      this.pages = Math.max(this.pages, pages);
      this.tell();
    };
    this.running.set(index, next);
    read(onPage).then(
      (candidates) => {
        this.running.delete(index);
        this.finished.push({ index, candidates });
        onPage();
      },
      (error: unknown) => {
        this.errors.push(error);
        this.tell();
      },
    );
  }

  /** next waits for a page or an end, and gives the reads that ended. */
  public async next(): Promise<FinishedRead[]> {
    if (!this.isDue) {
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
    }
    this.isDue = false;
    if (this.errors.length > 0) {
      throw this.errors[0];
    }
    const { finished } = this;
    this.finished = [];
    return finished;
  }

  private tell(): void {
    this.isDue = true;
    const { wake } = this;
    this.wake = null;
    wake?.();
  }
}
