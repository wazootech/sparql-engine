import * as fc from "fast-check";
import type { ExpressionCase } from "./expression-arbitrary.ts";
import process from "node:process";
import { expressionProperty, newFuzzStats } from "./expression-property.ts";

/**
 * Long local run of the expression differential property against Oxigraph:
 *
 *   bun run test:fuzz [--runs 100000] [--seed 42]
 *
 * Defaults to 10000 runs and a random seed. On a disagreement it prints the
 * shrunk counterexample with the seed and path that replay it, and exits 1.
 * Not part of CI, which runs the small seeded test in
 * expression-differential.test.ts.
 */

function option(name: string): number | undefined {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) {
    return undefined;
  }
  const value = Number(process.argv[index + 1]);
  if (!Number.isInteger(value)) {
    throw new Error(`--${name} needs an integer`);
  }
  return value;
}

const runs = option("runs") ?? 10_000;
const seed = option("seed") ?? Math.floor(Math.random() * 2 ** 31);
const stats = newFuzzStats();
const started = performance.now();
let run: fc.RunDetails<[ExpressionCase]> | undefined;
await fc.assert(expressionProperty(stats), {
  seed,
  numRuns: runs,
  // Replaces the default reporter, which would throw before the report below.
  noDefaultPlugins: true,
  plugins: [
    () => ({
      onAllRunsComplete(result: fc.RunDetails<[ExpressionCase]>) {
        run = result;
      },
    }),
  ],
});
if (run === undefined) {
  throw new Error("fast-check ended without reporting its runs");
}
const details: fc.RunDetails<[ExpressionCase]> = run;
const seconds = ((performance.now() - started) / 1000).toFixed(1);

console.log(
  `seed ${seed}: ${details.numRuns} runs in ${seconds}s, ${stats.compared} compared, ${stats.bothFailed} errors in both`,
);
for (const [reason, count] of stats.excluded) {
  console.log(`  excluded ${count}: ${reason}`);
}
if (details.failed) {
  console.log(
    `FAILED after ${details.numRuns} runs, ${details.numShrinks} shrinks`,
  );
  console.log(
    `replay: --seed ${details.seed} (fast-check path "${details.counterexamplePath}")`,
  );
  console.log(
    details.errorInstance instanceof Error
      ? details.errorInstance.message
      : String(details.errorInstance),
  );
  process.exit(1);
}
console.log("no disagreements");
