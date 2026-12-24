import { readFileSync } from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { loadManifest } from "./manifest.ts";
import { runSparql12Case, type Verdict } from "./sparql12-case.ts";

const FIXTURES_ROOT = fileURLToPath(
  new URL("./fixtures/sparql12/", import.meta.url),
);

// These two are W3C tests, unchanged. Each has a result file to compare with.
const W3C_CATEGORIES = ["eval-triple-terms", "expression"];

// These are short syntax samples written in this repo, not W3C tests, although
// they use W3C category names. They are parsed and never run.
const SAMPLE_CATEGORIES = [
  "codepoint-escapes",
  "grouping",
  "lang-basedir",
  "rdf11",
  "syntax",
  "syntax-triple-terms-negative",
  "syntax-triple-terms-positive",
  "version",
];

// A category that loads fewer cases than before fails the gate.
const EXPECTED_COMPARED = 46;
const EXPECTED_SAMPLES = 203;

function readFixture(file: string): string {
  return readFileSync(`${FIXTURES_ROOT}${file}`, "utf8");
}

/** runCategories runs every case and prints each one that fails. */
async function runCategories(categories: string[]): Promise<Verdict[]> {
  const verdicts: Verdict[] = [];
  for (const category of categories) {
    const { cases, skipped } = loadManifest(
      category,
      readFixture(`${category}/manifest.ttl`),
    );
    console.log(`${category}: ${cases.length} cases`);
    if (skipped > 0) {
      const detail = `${skipped} manifest entries of an unknown kind`;
      console.log(`[ERROR] ${category}: ${detail}`);
      verdicts.push({ status: "error", detail });
    }
    for (const testCase of cases) {
      const verdict = await runSparql12Case(testCase, readFixture);
      verdicts.push(verdict);
      if (verdict.status !== "pass") {
        console.log(
          `[${verdict.status.toUpperCase()}] ${testCase.id} ${testCase.name}: ${verdict.detail}`,
        );
      }
    }
  }
  return verdicts;
}

function countPasses(
  verdicts: Verdict[],
  how: "compared" | "parsed" | "rejected",
): number {
  return verdicts.filter((v) => v.status === "pass" && v.how === how).length;
}

const w3c = await runCategories(W3C_CATEGORIES);
const samples = await runCategories(SAMPLE_CATEGORIES);
const compared = countPasses(w3c, "compared");
const parsed = countPasses(samples, "parsed");
const rejected = countPasses(samples, "rejected");

console.log("=== SPARQL 1.2 runner ===");
console.log(`W3C tests, results compared: ${compared}/${w3c.length}`);
console.log(
  `syntax samples, only parsed: ${parsed + rejected}/${samples.length} ` +
    `(${parsed} accepted, ${rejected} rejected as expected)`,
);

if (
  compared < Math.max(w3c.length, EXPECTED_COMPARED) ||
  parsed + rejected < Math.max(samples.length, EXPECTED_SAMPLES)
) {
  console.error("\nSPARQL 1.2 gate FAILED.");
  process.exit(1);
}
console.log("\nSPARQL 1.2 gate passed.");
