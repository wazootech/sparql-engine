import * as fc from "fast-check";
import { test } from "node:test";
import { expressionProperty } from "./expression-property.ts";

/**
 * A small, seeded run of the expression differential property against
 * Oxigraph, so CI stays fast and deterministic. `bun run test:fuzz` runs the
 * same property for many more cases with any seed.
 */
test("random BIND and FILTER expressions agree with Oxigraph", async () => {
  await fc.assert(expressionProperty(), { seed: 344, numRuns: 300 });
});
