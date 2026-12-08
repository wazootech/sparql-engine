import fc from "fast-check";
import { expressionCase } from "./expression-arbitrary.ts";
import { exclusionFor } from "./expression-exclusions.ts";
import { explainDisagreement } from "./expression-explanations.ts";
import { compareEngines, describeRows } from "./expression-oracle.ts";

/** FuzzStats counts what one run of the property saw. */
export interface FuzzStats {
  /** compared counts cases run on both engines. */
  compared: number;
  /** bothFailed counts compared cases where both engines threw. */
  bothFailed: number;
  /** excluded counts skipped or explained cases by reason. */
  excluded: Map<string, number>;
}

/** newFuzzStats starts empty counters. */
export function newFuzzStats(): FuzzStats {
  return { compared: 0, bothFailed: 0, excluded: new Map() };
}

function countExcluded(stats: FuzzStats, reason: string): true {
  stats.excluded.set(reason, (stats.excluded.get(reason) ?? 0) + 1);
  return true;
}

/**
 * expressionProperty asserts that sparql-engine and Oxigraph agree on every
 * generated case that no exclusion covers and no explanation accounts for.
 */
export function expressionProperty(stats: FuzzStats = newFuzzStats()) {
  return fc.asyncProperty(expressionCase, async (generated) => {
    const exclusion = exclusionFor(generated);
    if (exclusion !== undefined) {
      return countExcluded(stats, exclusion.reason);
    }
    stats.compared++;
    const comparison = await compareEngines(generated);
    if (comparison.agree) {
      const failed = !(comparison.wazoo instanceof Map);
      stats.bothFailed += failed ? 1 : 0;
      return true;
    }
    const explanation = await explainDisagreement(generated);
    if (explanation !== undefined) {
      return countExcluded(stats, explanation.reason);
    }
    throw new Error(
      `engines disagree\n  query: ${comparison.query}\n` +
        `  sparql-engine: ${describeRows(comparison.wazoo)}\n` +
        `  oxigraph:      ${describeRows(comparison.oxigraph)}`,
    );
  });
}
