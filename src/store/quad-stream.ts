// quad-stream.ts is the RDF/JS stream surface of the JavaScript-runtime build: MemoryStream, the
// data-listener binding the shared store uses, and the generic match stream.
// scriptc replaces this module with quad-stream.native.ts (cli/tsconfig.json);
// the native CLI answers every scan through MemoryStore.getQuads instead.
import type {
  RdfQuad,
  RdfSource,
  RdfStream,
  RdfTerm,
} from "@/parser/rdf-terms.ts";
import type { QuadEventSource } from "@/store/quad-event-source.ts";

import { MiniEventEmitter } from "@/store/event-emitter-base.ts";

type Listener = (...args: unknown[]) => void;
/**
 * MemoryStream is a minimal, zero-dependency RDF/JS Stream that replays a
 * fixed set of quads with Node Readable-compatible semantics:
 *
 * - attaching a `data` listener switches to flow mode and drains the quads,
 * - attaching a `readable` listener (or calling `read()`) enables pull mode,
 * - attaching only `end`/`error` listeners (a bare completion signal, as
 *   `promisifyEventEmitter` does for store operations) ends the stream once
 *   nothing else is consuming it,
 * - `end` is only emitted after every quad has been consumed.
 *
 * It implements the full EventEmitter surface required by the `rdfjs.Stream`
 * interface without depending on Node's `events` module, keeping the engine
 * runtime dependency-free and browser-friendly.
 */
export class MemoryStream
  extends MiniEventEmitter
  implements RdfStream<RdfQuad>
{
  private _ended = false;
  private _flowing = false;
  private _readStarted = false;
  private _paused = false;
  /** Index of the next quad. `quads.shift()` is slow for big arrays in V8. */
  private _next = 0;

  public constructor(private readonly quads: RdfQuad[]) {
    super();
  }

  public read(): RdfQuad | null {
    this._readStarted = true;
    const quad = this._take();
    if (quad === undefined) {
      this._end();
      return null;
    }
    return quad;
  }

  public [Symbol.iterator](): Iterator<RdfQuad> {
    return this.quads.slice(this._next)[Symbol.iterator]();
  }

  /** pause stops flow mode after the current quad, until resume() is called. */
  public pause(): this {
    this._paused = true;
    return this;
  }

  /** resume continues flow mode after pause(). */
  public resume(): this {
    this._paused = false;
    if (this._flowing) this._startFlowing();
    return this;
  }

  public destroy(error?: Error): void {
    if (error) {
      this.emit("error", error);
    }
    this._ended = true;
    this.removeAllListeners();
  }

  public override on(eventName: string | symbol, listener: Listener): this {
    this.onRaw(eventName, listener);
    if (eventName === "data" && !this._ended && !this._flowing) {
      this._startFlowing();
    }
    if (eventName === "readable" && !this._ended && this._hasNext()) {
      queueMicrotask(() => {
        if (
          !this._ended &&
          this._hasNext() &&
          this.listenerCount("readable") > 0
        ) {
          this.emit("readable");
        }
      });
    }
    if (eventName === "end" && !this._ended) {
      queueMicrotask(() => {
        if (
          !this._ended &&
          !this._flowing &&
          !this._readStarted &&
          this.listenerCount("data") === 0 &&
          this.listenerCount("readable") === 0
        ) {
          this._end();
        }
      });
    }
    return this;
  }

  private _hasNext(): boolean {
    return this._next < this.quads.length;
  }

  private _take(): RdfQuad | undefined {
    return this._hasNext() ? this.quads[this._next++] : undefined;
  }

  private _startFlowing(): void {
    this._flowing = true;
    queueMicrotask(() => this._drain());
  }

  private _drain(): void {
    if (this._ended || !this._flowing || this._paused) {
      return;
    }
    while (this.listenerCount("data") > 0 && !this._paused) {
      const quad = this._take();
      if (quad === undefined) {
        break;
      }
      this.emit("data", quad);
    }
    if (!this._hasNext() && !this._paused) {
      this._end();
    }
  }

  private _end(): void {
    if (this._ended) {
      return;
    }
    this._ended = true;
    this.emit("end");
  }
}

/**
 * subscribeQuadData registers a data listener on an RDF/JS quad stream. The
 * binding lives here so the shared store never casts a stream to the local
 * event-source surface.
 */
export function subscribeQuadData(
  stream: RdfStream<RdfQuad>,
  listener: (quad: RdfQuad) => void,
): void {
  (stream as unknown as QuadEventSource).on("data", listener);
}

/**
 * matchQuadStream starts a store scan and returns its RDF/JS quad stream.
 */
export function matchQuadStream(
  store: RdfSource<RdfQuad>,
  subject?: RdfTerm | null,
  predicate?: RdfTerm | null,
  object?: RdfTerm | null,
  graph?: RdfTerm | null,
): RdfStream<RdfQuad> {
  return store.match(subject, predicate, object, graph);
}
