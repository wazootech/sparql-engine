// Run by src/evaluator/fresh-blank-nodes.test.ts, once per process.
import { freshBlankNode } from "../src/term/fresh-blank-node.ts";

console.log(freshBlankNode().value);
