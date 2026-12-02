import type { RdfBlankNode } from "@/parser/rdf-terms.ts";
import { blankNodeTerm } from "@/parser/term-values.ts";

let prefix = "";
let counter = 0;

/**
 * freshBlankNode returns a blank node whose label no other engine or process
 * makes. Stores keep labels, so a counter alone would give two different nodes
 * the same one once a second engine writes to the same stored data. The prefix
 * is made on first use because Cloudflare Workers forbids randomness at load
 * time. `DataFactory.blankNode()` stays a plain counter, so that it can be
 * called at load time and gives repeatable output.
 */
export function freshBlankNode(): RdfBlankNode {
  if (prefix === "") {
    for (const byte of crypto.getRandomValues(new Uint8Array(10))) {
      prefix += byte.toString(16).padStart(2, "0");
    }
  }
  counter += 1;
  return blankNodeTerm(`b${prefix}_${counter}`);
}
