# AI agent coding guidelines

This document serves as the authoritative behavioral and stylistic manual for
all AI Agents writing code in this repository.

## Workspace boundary

This repository is the `@wazootech/sparql-engine` package, an independent child
repository in the Wazoo multi-repo workspace.

## Declarative clarity and naming conventions

- **Zero cryptic abbreviations:** Never utilize ambiguous shorthand (`rs`,
  `res`, `q`, `err`). Use `resultSet`, `response`, `quad`, `error`.
- **Direct file-symbol alignment:** Source filenames must match exported primary
  symbols using lowercase kebab-case (e.g. `wazoo-sparql-engine.ts`).
- **JSDoc semantics:** JSDoc comments for all exported symbols MUST begin
  directly with the symbol's exact name.

## Import path conventions

- **In-repo imports:** Use `@/` mapped to `./src/`.
- **Public exports:** Use `@wazootech/sparql-engine` in consumer packages, never
  `@/`.

## Docs maintenance (wiki sync)

We keep `docs/` in sync with the source tree using the sync prompt
(`repos/wiki/docs/wiki-sync/sync.md` in the Wazoo wiki toolchain repo). This wiki uses the drift-free default: `detail_level: minimal`
— `docs/` carries no line numbers, no machine-specific measurement numbers, and
no test counts. README.md owns the numbers; the wiki keeps structure and
methodology prose. To opt into the detailed style, change this directive to
`line-numbers`, `measurements`, or `full`.

## Verification

Run local checks before staging:

```sh
bun run ci
```

## Changing joins, store reads or planning

Fixes here have often moved a cost instead of removing it. Before you start:

1. Read [`docs/decisions.md`](docs/decisions.md), and `git log` of the files you
   will change.
1. Write in the issue or pull request what should get better, by how much, and
   what could get worse.
1. If no scorecard case shows the problem, add one first, in its own commit, so
   that the change shows in the numbers. A new kind of store read, such as an
   optional store method, needs its own store in `bench/scorecard.ts`.

Then:

- `bun run scorecard` must show no `worse` line. If one is worth it, a person has
  to accept it: name it in the pull request with the reason, then run
  `bun run scorecard --write`. Never change a case to make a change pass.
- A bad case that a review finds becomes a scorecard case.
- After two reviews that ask for changes to the approach, stop patching. Write
  down what failed, and choose the next design before writing code.
- Add an entry to `docs/decisions.md`, also for what didn't work.

## Toolchain (Bun)

The toolchain is Bun (cutover tracked in wazootech/workspace#50), and the code
stays Node-compatible:

- Use `node:` APIs, never `Deno.*` (`node:fs`, `node:path`, `node:process`,
  `node:child_process`). A file path from `import.meta.url` goes through
  `fileURLToPath`. The one deliberate host probe is `LOAD`'s default reader in
  `src/evaluator/update-evaluator.ts`, which reaches for `Deno` or `Bun` on
  `globalThis` so the published package works for Deno and Bun consumers.
- Tests use `node:test` (`test`) and `node:assert/strict`; `test/thrown.ts` has
  `thrown`/`rejected` for the value-returning `assertThrows`/`assertRejects`. No
  `@std/assert`, no `bun:test`.
- Benches register with `bench()` from `bench/bench.ts` (mitata) and end with
  `await runBenches()`.
- Spawn the running Bun with `test/run-process.ts` (`scriptCommand`,
  `testCommand`, `compileCommand`), not a hard-coded binary name.
- `package.json` is the published manifest. `exports` points at `dist/`, which
  `bun run build` makes with tsdown (`tsdown.config.ts`; it needs Node.js 22.18 or
  24.11 and newer). To add an export path, add its entry there too, and give two
  exports of one source file one shared output file. `scripts/package-exports.json`
  lists every exported name; update it when you add or remove one on purpose.
- Keep `dependencies` to what the built files import, which is only
  `@rdfjs/types`, for types. Everything else is a `devDependency`.
- `bun run check:package` packs `dist/`, installs the file in an empty project and
  uses it on Node.js, Bun and Deno, which must all be on your PATH. Run
  `bun run build` first. It is not part of `bun run ci`; CI runs it on Linux and
  Windows.
- `bun run ci` is the whole local gate: `bun fmt --check`, Oxlint, `bun check`,
  `parser:check`, `bun test --timeout 120000` (cold comunica
  parity suites need it), the publish-graph check, the bench budget and the
  W3C/RDF/EXISTS gates. Regenerate parsers with `bun run parser:generate`.
- Comunica is the parity reference and is resolved from `bun.lock`. Do not bump
  it without a separate parity review: SELECT parity and the benchmarks compare
  computed numerics by value (`normalizeNumericTerm`), CONSTRUCT and update
  results compare them by spelling.
- Merging a new `version` to `main` publishes it to npm (`publish.yml`); see
  [Releases](README.md#releases). Never run `npm publish` by hand.
- The playground still bundles engine 0.4.1 from JSR
  (`@wazoo/sparql-engine-published`), which is the only reason for the `@jsr`
  scope in `bunfig.toml`.

## Code health

Family-wide rules live in the
[wazootech workspace constitution](https://github.com/wazootech/workspace/blob/main/AGENTS.md#code-health-standards);
this repo's specifics:

- Before pushing, run `bun run ci`; CI runs it on every pull request and push to
  `main`.
- Oxlint (`.oxlintrc.json`) enforces `no-explicit-any` and `ban-ts-comment` (no
  `@ts-ignore`), and `tsconfig.json` sets `strict: true`.
- Exempt: the generated `src/parser/parser.ts` and
  `src/parser/turtle-generated.ts`; regenerate them, never hand-edit. The
  generator tools (`jison`, `ebnf-parser`, `n3`, `n3-rdfstar`) are
  `devDependencies`.
- `secret-scan.yml` runs gitleaks on every pull request and push to `main`;
  never commit credentials.
- Bun runs on `1.x` in every workflow and CI installs with
  `bun install --frozen-lockfile`, so commit any `bun.lock` change.
- `code-health.yml` fails on a file over 120 lines of code (300 for tests);
  files that were already over it are listed there with a ceiling that only
  shrinks. A `TODO`/`FIXME` without an issue link only warns. It skips the two generated parsers and
  `playground/app.js`.
- `.github/CODEOWNERS` routes review to the repo owner.
