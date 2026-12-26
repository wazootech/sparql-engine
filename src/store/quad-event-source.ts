import type { RdfQuad } from "@/parser/rdf-terms.ts";

/**
 * QuadEventSource is the listener-registration surface of an RDF/JS quad
 * stream that the engine relies on. It is declared locally so event
 * subscription resolves to this structural type rather than to the type-only
 * `@rdfjs/types` package, which has no runtime implementation to compile.
 */
export interface QuadEventSource {
  on(event: "data", listener: (quad: RdfQuad) => void): unknown;
  on(event: "end", listener: () => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
}

/**
 * PausableSource is a stream that may have pause(), resume() and destroy(), as
 * those of Node do. RDF/JS requires none of them.
 */
export type PausableSource = QuadEventSource & {
  pause?: () => unknown;
  resume?: () => unknown;
  destroy?: () => unknown;
};
