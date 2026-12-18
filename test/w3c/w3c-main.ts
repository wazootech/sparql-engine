import { finish } from "../indexeddb-prototype/adapter.ts";
import { loadManifest } from "./manifest.ts";
import type { W3cTestCase } from "./manifest.ts";
import { W3cRunner } from "./runner.ts";
import process from "node:process";
import { readFileSync } from "node:fs";

/**
 * W3C_BASE_RESOLVER resolves fixture paths on disk. The fixtures live in
 * test/w3c/fixtures/sparql11/<category>/<file>.
 */
const FIXTURES_ROOT = new URL(
  "./fixtures/sparql11/",
  import.meta.url,
).pathname.replace(/^\/([A-Za-z]:)/, "$1");

const CATEGORIES = [
  // Query evaluation core.
  "aggregates",
  "bind",
  "bindings",
  "cast",
  "construct",
  "distinct",
  "exists",
  "functions",
  "grouping",
  "negation",
  "optional",
  "order",
  "project-expression",
  "property-path",
  "reduced",
  "subquery",
  "syntax-query",
  "union",
  "values",
  // Update evaluation core.
  "add",
  "basic-update",
  "clear",
  "copy",
  "delete",
  "delete-data",
  "delete-insert",
  "delete-where",
  "drop",
  "move",
  "syntax-update",
  "update-silent",
];

function readFixture(file: string): string {
  // Every reference (manifest, query, data, result) is relative to the
  // fixtures root; W3cTestCase file fields already carry the category prefix.
  return readFileSync(`${FIXTURES_ROOT}${file}`, "utf8");
}

function loadAllCases(): { cases: W3cTestCase[]; skipped: number } {
  const cases: W3cTestCase[] = [];
  let skipped = 0;
  for (const category of CATEGORIES) {
    const manifestText = readFixture(`${category}/manifest.ttl`);
    const loaded = loadManifest(category, manifestText);
    cases.push(...loaded.cases);
    skipped += loaded.skipped;
  }
  return { cases, skipped };
}

function printReport(
  report: Awaited<ReturnType<W3cRunner["run"]>>,
  skipped: number,
): void {
  console.log("=== W3C SPARQL 1.1 differential runner ===");
  console.log(`total:      ${report.total}`);
  console.log(`pass:       ${report.pass}`);
  console.log(`gap:        ${report.gap}`);
  console.log(`error:      ${report.error}`);
  console.log(`allowlisted:${report.allowlisted}`);
  console.log(`skipped:    ${skipped}`);

  if (report.gapDetails.length > 0) {
    console.log("\n--- parity gaps (wazoo disagrees with comunica) ---");
    for (const gap of report.gapDetails) {
      console.log(`\n[${gap.id}] ${gap.name}`);
      console.log(
        gap.detail
          .split("\n")
          .map((line) => `  ${line}`)
          .join("\n"),
      );
    }
  }
  if (report.errorDetails.length > 0) {
    console.log("\n--- runner errors ---");
    for (const entry of report.errorDetails) {
      console.log(`\n[${entry.id}] ${entry.name}\n  ${entry.detail}`);
    }
  }
  if (report.conformance.length > 0) {
    const conforms = report.conformance.filter(
      (c) => c.wazoo === "conforms" && c.comunica === "conforms",
    ).length;
    const wazooConforms = report.conformance.filter(
      (c) => c.wazoo === "conforms",
    ).length;
    const wazooDeviations = report.conformance.filter(
      (c) => c.wazoo === "deviates",
    ).length;
    const comunicaDeviations = report.conformance.filter(
      (c) => c.comunica === "deviates",
    ).length;
    console.log("\n--- conformance soft-report (parseable results only) ---");
    console.log(
      `checked: ${report.conformance.length} | wazoo conforms: ${wazooConforms}/${report.conformance.length} | both conform: ${conforms} | ` +
        `wazoo deviates: ${wazooDeviations} | comunica deviates: ` +
        `${comunicaDeviations}`,
    );
    const asymmetric = report.conformance.filter((c) => c.wazoo !== c.comunica);
    for (const entry of asymmetric.slice(0, 10)) {
      console.log(
        `  [${entry.id}] wazoo=${entry.wazoo} comunica=${entry.comunica}`,
      );
    }
  }
}

const { cases, skipped } = loadAllCases();
const report = await new W3cRunner(readFixture).run(cases);
await finish();
printReport(report, skipped);

// Coverage gate: the terminal milestone requires a full pass — every test
// green (345/345), i.e. zero parity gaps. Runner errors are always fatal —
// they indicate a harness bug, not a parity gap.
const threshold = report.total;
if (report.pass < threshold || report.error > 0) {
  console.error(
    `\nW3C differential gate FAILED: ${report.pass}/${report.total} pass is ` +
      `below the ${threshold} (100%) threshold, with ${report.gap} parity ` +
      `gap(s) and ${report.error} error(s). The parity-gap count is the ` +
      `tracked progress metric — each gap is a place wazoo must converge ` +
      `with comunica.`,
  );
  process.exit(1);
}
console.log(
  `\nW3C differential gate passed: ${report.pass}/${report.total} pass is at ` +
    `or above the ${threshold} (100%) threshold (plus ` +
    `${report.allowlisted} allowlisted documented divergences).`,
);
