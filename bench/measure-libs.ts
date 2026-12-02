// Library-size measurement for the README's size comparison. Measures what a
// consumer must have on disk for each engine:
//
//   - wazoo:  the npm package (built JavaScript and types, README.md and the
//              licenses), broken down by file.
//   - oxigraph: the installed npm package, broken down into the WASM binary
//              vs the JS glue.
//   - comunica: @comunica/query-sparql-rdfjs-lite plus its full transitive
//              dependency closure, broken down by the root package's direct
//              dependencies.
//
// Prints one JSON document to stdout; bench/treemap.ts consumes it.
//
// Run: bun run bench:size (it needs a fresh dist/, so it builds first)

import process from "node:process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { measureWazooPackage } from "./wazoo-artifact.ts";

interface Sized {
  name: string;
  bytes: number;
  children?: Sized[];
}

function dirBytes(dir: string): number {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      total += dirBytes(join(dir, entry.name));
    } else {
      total += statSync(join(dir, entry.name)).size;
    }
  }
  return total;
}

/* ------------------------------------------------------------------ */
/* npm resolution through node_modules (Bun's hoisted layout) */
/* ------------------------------------------------------------------ */

const NODE_MODULES = join(process.cwd(), "node_modules");

/** name -> highest installed version dir, from a scan of node_modules. */
const installed = new Map<string, string>();

/**
 * scanHoisted indexes a flat node_modules (the Bun/npm layout): every
 * top-level package, scoped ones one level down, is the installed copy.
 */
function scanHoisted(): void {
  for (const entry of readdirSync(NODE_MODULES, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) {
      continue;
    }
    if (!entry.name.startsWith("@")) {
      installed.set(entry.name, join(NODE_MODULES, entry.name));
      continue;
    }
    for (const scoped of readdirSync(join(NODE_MODULES, entry.name), {
      withFileTypes: true,
    })) {
      installed.set(
        `${entry.name}/${scoped.name}`,
        join(NODE_MODULES, entry.name, scoped.name),
      );
    }
  }
}

function comunicaArtifact(): Sized {
  const rootName = "@comunica/query-sparql-rdfjs-lite";
  const rootDir = installed.get(rootName);
  if (rootDir === undefined) {
    throw new Error(`comunica not installed; run bun install first`);
  }
  const rootPkg = JSON.parse(
    readFileSync(join(rootDir, "package.json"), "utf8"),
  ) as {
    dependencies?: Record<string, string>;
    optionalDependencies?: Record<string, string>;
  };
  const directDeps = [
    ...Object.keys(rootPkg.dependencies ?? {}),
    ...Object.keys(rootPkg.optionalDependencies ?? {}),
  ];

  // Cache each package's own bytes, then compute subtree sizes.
  const self = new Map<string, number>();
  const closure = new Set<string>();
  const collect = (name: string): void => {
    if (closure.has(name)) {
      return;
    }
    closure.add(name);
    const dir = installed.get(name);
    if (dir === undefined) {
      return;
    }
    self.set(name, dirBytes(dir));
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
    };
    for (const dep of [
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.optionalDependencies ?? {}),
    ]) {
      collect(dep);
    }
  };
  collect(rootName);

  const total = [...closure].reduce(
    (sum, name) => sum + (self.get(name) ?? 0),
    0,
  );

  // Exclusive attribution: each closure package belongs to the direct
  // dependency that reaches it first (in directDeps order), so the child
  // sets partition the closure — a valid treemap hierarchy that sums to
  // the total.
  const depsOf = new Map<string, string[]>();
  for (const name of closure) {
    const dir = installed.get(name);
    if (dir === undefined) {
      continue;
    }
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
    };
    depsOf.set(name, [
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.optionalDependencies ?? {}),
    ]);
  }
  const attribution = new Map<string, string>(); // package -> owning direct dep
  for (const dep of directDeps) {
    const queue = [dep];
    while (queue.length > 0) {
      const current = queue.shift()!;
      if (attribution.has(current) || current === rootName) {
        continue;
      }
      attribution.set(current, dep);
      for (const next of depsOf.get(current) ?? []) {
        queue.push(next);
      }
    }
  }
  const byOwner = new Map<string, number>();
  for (const [name, owner] of attribution) {
    byOwner.set(owner, (byOwner.get(owner) ?? 0) + (self.get(name) ?? 0));
  }
  const children = [...byOwner.entries()]
    .map(([name, bytes]) => ({ name, bytes }))
    .sort((a, b) => b.bytes - a.bytes);
  console.error(
    `comunica closure: ${closure.size} packages, ${total} bytes on disk`,
  );
  return { name: "comunica", bytes: total, children };
}

/* ------------------------------------------------------------------ */
/* oxigraph                                                           */
/* ------------------------------------------------------------------ */

function oxigraphArtifact(): Sized {
  const dir = installed.get("oxigraph");
  if (dir === undefined) {
    throw new Error(`oxigraph not installed; run bun install first`);
  }
  let wasm = 0;
  let glue = 0;
  const walk = (d: string): void => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const path = join(d, entry.name);
      if (entry.isDirectory()) {
        walk(path);
      } else {
        const size = statSync(path).size;
        if (entry.name.endsWith(".wasm")) {
          wasm += size;
        } else {
          glue += size;
        }
      }
    }
  };
  walk(dir);
  return {
    name: "oxigraph",
    bytes: wasm + glue,
    children: [
      { name: "WASM runtime", bytes: wasm },
      { name: "JS glue + types", bytes: glue },
    ],
  };
}

scanHoisted();
const wazoo = measureWazooPackage();
const result = {
  generatedAt: new Date().toISOString(),
  engines: [wazoo.artifact, oxigraphArtifact(), comunicaArtifact()],
  wazoo: {
    artifactBytes: wazoo.artifact.bytes,
    gzipBytes: wazoo.gzipBytes,
    files: wazoo.files,
  },
};
console.log(JSON.stringify(result, null, 2));
