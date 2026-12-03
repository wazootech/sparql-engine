// scriptc replaces this module with deferred-quad-stream.native.ts
// (cli/tsconfig.json), like quad-stream.ts.
import type { RdfQuad, RdfStream } from "@/parser/rdf-terms.ts";
import { MiniEventEmitter } from "@/store/event-emitter-base.ts";

/**
 * DeferredQuadStream emits quads that are still being read when a caller
 * subscribes. It only flows (`data`, `end`, `error`), which is how the engine
 * reads every store; `read()` never has anything to return.
 */
class DeferredQuadStream
  extends MiniEventEmitter
  implements RdfStream<RdfQuad>
{
  public constructor(quads: Promise<RdfQuad[]>) {
    super();
    quads.then(
      (items) => {
        for (const item of items) {
          this.emit("data", item);
        }
        this.emit("end");
      },
      (error: unknown) => this.emit("error", error),
    );
  }

  public read(): RdfQuad | null {
    return null;
  }
}

/**
 * deferredQuadStream returns a stream of the quads a promise resolves to. A
 * rejection becomes the stream's `error` event.
 */
export function deferredQuadStream(
  quads: Promise<RdfQuad[]>,
): RdfStream<RdfQuad> {
  return new DeferredQuadStream(quads);
}
