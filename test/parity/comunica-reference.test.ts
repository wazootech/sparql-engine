import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";

test("Comunica parity uses the exact documented reference", () => {
  const require = createRequire(import.meta.url);
  const name = "@comunica/query-sparql-rdfjs-lite";
  const { version } = require(`${name}/package.json`);
  const { devDependencies } = require("../../package.json");
  assert.equal(devDependencies[name], version);
  const guide = readFileSync(
    new URL("../../docs/05-testing.md", import.meta.url),
    "utf8",
  );
  assert.ok(
    guide.includes(`\`${name}@${version}\``),
    "Update the parity reference in docs/05-testing.md",
  );
});
