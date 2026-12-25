import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type {
  RdfQuad,
  RdfSource,
  RdfStream,
  RdfTerm,
} from "@/parser/rdf-terms.ts";
import type { QuadEventSource } from "@/store/quad-event-source.ts";

/**
 * matchQuadsViaStream drains an RDF/JS store.match stream into an array, or
 * closes the stream at `most` quads or an execution limit. The JavaScript-runtime build
 * uses this for generic Source implementations; scriptc replaces this module
 * with quad-store-stream.native.ts (see cli/tsconfig.json).
 */
export async function matchQuadsViaStream(
  store: RdfSource<RdfQuad>,
  subject: RdfTerm | null,
  predicate: RdfTerm | null,
  object: RdfTerm | null,
  graph: RdfTerm | null,
  limits?: ExecutionLimits,
  most?: number,
): Promise<RdfQuad[]> {
  const quads = await drainStream(
    () => store.match(subject, predicate, object, graph),
    limits,
    most,
  );
  return quads!;
}

/**
 * drainStream collects the quads of a stream into an array. It closes the stream
 * at `most` quads, so a store that pages its reads reads no further page. It
 * gives null if there is no stream.
 */
export function drainStream(
  open: () => RdfStream<RdfQuad> | null,
  limits?: ExecutionLimits,
  most = Number.POSITIVE_INFINITY,
): Promise<RdfQuad[] | null> {
  return new Promise<RdfQuad[] | null>((resolve, reject) => {
    limits?.countScan();
    let quads: RdfQuad[] = [];
    let stopped = false;
    const opened = open();
    if (opened === null) {
      resolve(null);
      return;
    }
    const stream = opened as unknown as QuadEventSource & {
      destroy?: () => void;
    };
    stream.on("data", (quad: RdfQuad) => {
      if (stopped) {
        return;
      }
      try {
        limits?.countScannedQuad(quad);
        quads.push(quad);
        if (quads.length < most) {
          return;
        }
        resolve(quads);
      } catch (error) {
        quads = [];
        reject(error);
      }
      stopped = true;
      // RDF/JS streams need not have destroy; Node and web-backed ones do.
      stream.destroy?.();
    });
    stream.on("end", () => resolve(quads));
    stream.on("error", reject);
  });
}

/**
 * anyQuadViaStream reports whether a graph holds a quad that `accept` takes.
 * It closes the stream at the first one, so a store that pages its reads reads
 * no further page.
 */
export function anyQuadViaStream(
  store: RdfSource<RdfQuad>,
  graph: RdfTerm,
  accept: (quad: RdfQuad) => boolean,
  limits?: ExecutionLimits,
): Promise<boolean> {
  return new Promise<boolean>((resolve, reject) => {
    limits?.countScan();
    let stopped = false;
    const stream = store.match(
      null,
      null,
      null,
      graph,
    ) as unknown as QuadEventSource & { destroy?: () => void };
    stream.on("data", (quad: RdfQuad) => {
      if (stopped) {
        return;
      }
      try {
        limits?.countScannedQuad(quad);
        if (!accept(quad)) {
          return;
        }
        resolve(true);
      } catch (error) {
        reject(error);
      }
      stopped = true;
      stream.destroy?.();
    });
    stream.on("end", () => resolve(false));
    stream.on("error", reject);
  });
}
