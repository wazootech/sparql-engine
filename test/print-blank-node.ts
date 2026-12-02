// Run by src/evaluator/fresh-blank-nodes.test.ts, once per process.
import { DataFactory } from "../src/term/mod.ts";

console.log(DataFactory.blankNode().value);
