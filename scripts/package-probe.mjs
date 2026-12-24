// Loads every export of the installed package and runs one update and one
// query through it, then prints what it saw as one line of JSON.
// check-package.ts runs this same file on Node.js, Bun and Deno and compares
// the lines, so it uses only syntax and globals that all three have.
//
// Usage: <runtime> package-probe.mjs <package specifier> <subpath,subpath,…>
import process from "node:process";

const [base, subpaths] = process.argv.slice(2);

const exports = {};
for (const subpath of subpaths.split(",")) {
  const module = await import(base + subpath.slice(1));
  exports[subpath] = Object.keys(module).sort();
}

const { MemoryStore, parseTurtleQuads, serializeTurtle, WazooSparqlEngine } =
  await import(base);
const { DataFactory } = await import(`${base}/data-model`);
const { SparqlParser } = await import(`${base}/parser`);

const store = new MemoryStore();
for (const quad of parseTurtleQuads(
  '@prefix : <https://example.org/> . :alice :age 41 ; :name "Alice"@en .',
)) {
  store.addQuad(quad);
}
const engine = new WazooSparqlEngine({ store });
await engine.execute({
  query:
    "PREFIX : <https://example.org/> INSERT { ?s :next ?n } WHERE { ?s :age ?a BIND(?a + 1 AS ?n) }",
});
const select = await engine.execute({
  query: "SELECT ?p ?o WHERE { ?s ?p ?o } ORDER BY ?p",
});
const next = DataFactory.namedNode("https://example.org/next");
const quads = await new Promise((resolve, reject) => {
  const found = [];
  store
    .match(null, next)
    .on("data", (quad) => found.push(quad))
    .on("error", reject)
    .on("end", () => resolve(found));
});

// Node.js has the smallest call stack of the three, so this large graph checks
// that the writer does not pass one argument per line (sparql-engine#390).
const { namedNode, literal, quad } = DataFactory;
const large = (graph) =>
  Array.from({ length: 200_000 }, (_, n) =>
    quad(namedNode(`urn:s${n}`), next, literal(String(n)), graph),
  );
const largeGraphLines = [large(DataFactory.defaultGraph()), large(next)].map(
  (graph) => serializeTurtle(graph).split("\n").length,
);

// Only Node.js copies a long string each time code adds to it and then reads
// it, so this checks that resolving a long IRI stays linear. It takes
// milliseconds; when each `..` copied the whole path, it took about 10 seconds.
// The query doubles two short strings 16 times to build the IRI.
let doubling = 'BIND("x/" AS ?a0) BIND("y/../" AS ?b0)';
for (let n = 0; n < 16; n++) {
  doubling += ` BIND(CONCAT(?a${n}, ?a${n}) AS ?a${n + 1})`;
  doubling += ` BIND(CONCAT(?b${n}, ?b${n}) AS ?b${n + 1})`;
}
const started = performance.now();
const longIri = await engine.execute({
  query: `BASE <http://h/a> SELECT (STRLEN(STR(IRI(CONCAT(?a16, ?b16)))) AS ?length) { ${doubling} }`,
});
if (performance.now() - started > 3_000) {
  throw new Error("IRI() took over 3 seconds for a long path");
}

console.log(
  JSON.stringify({
    largeGraphLines,
    longIri,
    exports,
    queryType: new SparqlParser().parse("ASK { ?s ?p ?o }").queryType,
    select,
    turtle: serializeTurtle(quads),
  }),
);
