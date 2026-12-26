import type { RdfQuad, RdfStream } from "@/parser/rdf-terms.ts";

/** PAGE is how many quads a request returns, as in the Worlds stores. */
const PAGE = 1000;

/**
 * Rounds counts the requests that wait for each other. All that are open at the
 * same time are answered together, once the engine has nothing else to do.
 */
export class Rounds {
  public count = 0;
  private waiting: (() => void)[] = [];

  /** answer resolves at the end of the round. */
  public answer(): Promise<void> {
    return new Promise((resolve) => {
      this.waiting.push(resolve);
      if (this.waiting.length > 1) return;
      setImmediate(() => {
        this.count++;
        const answered = this.waiting;
        this.waiting = [];
        for (const one of answered) one();
      });
    });
  }
}

type Listener = (...args: unknown[]) => void;

/**
 * pagedStream gives quads page by page, and takes a round for each. A lookup of
 * several `terms` also takes a round for each page of those.
 */
export function pagedStream(
  quads: RdfQuad[],
  rounds: Rounds,
  terms = 0,
): RdfStream {
  const least = Math.ceil(terms / PAGE);
  let requests = 0;
  const listeners = new Map<string | symbol, Listener>();
  let next = 0;
  let paused = false;
  let running = false;
  let closed = false;
  const run = async (): Promise<void> => {
    if (running) return;
    running = true;
    while (!closed && !paused) {
      // Resuming after the last quad takes no request. D1 can take one there, but it
      // takes that one without a pause too, so it makes no difference.
      if (next % PAGE === 0 && (next === 0 || next < quads.length)) {
        await rounds.answer();
        requests++;
      }
      const end = Math.min(quads.length, next - (next % PAGE) + PAGE);
      while (next < end && !closed && !paused) {
        listeners.get("data")?.(quads[next++]);
      }
      if (next === quads.length && !closed && !paused) {
        for (; requests < least; requests++) await rounds.answer();
        closed = true;
        listeners.get("end")?.();
      }
    }
    running = false;
  };
  const stream = {
    on(event: string | symbol, listener: Listener) {
      listeners.set(event, listener);
      if (event === "data") queueMicrotask(() => void run());
      return stream;
    },
    read: () => null,
    pause: () => {
      paused = true;
    },
    resume: () => {
      paused = false;
      void run();
    },
    destroy: () => {
      closed = true;
    },
  };
  return stream;
}
