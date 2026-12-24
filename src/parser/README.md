# In-repo SPARQL parser

This project's SPARQL parser, derived from the **sparqljs** 3.7.4 grammar and
maintained in-repo as a first-party module, extended with the SPARQL 1.2 surface
that upstream's grammar does not whitelist.

## Why this exists

The [parity contract](../../docs/05-testing.md#differential-parity-the-projects-core-test) is behavioral equivalence with
`@comunica/query-sparql-rdfjs-lite`, and the target is a superset: anything
Comunica can run, the wazoo engine must run. Comunica 5.x parses SPARQL with
`@traqula/parser-sparql-1-2`, which accepts `LANGDIR(...)` — but the wazoo
engine's sparqljs 3.7.4 grammar rejects **all four** SPARQL 1.2
direction-function names (they are not in its builtin whitelist), so `LANGDIR`
was a real, reachable parity gap: Comunica ran it, wazoo could not even parse
it.

Rather than depend on upstream sparqljs's release cadence, the parser is
maintained in-repo and patched in-place. The patch is deliberately tiny: a pure
lexer whitelist extension, so the existing generated grammar productions handle
the new names with no grammar surgery.

## What lives here

| File                                     | Origin                              | Notes                                                                                                                                  |
| ---------------------------------------- | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `parser.ts`                              | generated from `sparql.jison`       | Typed tables, lexer rules and action switch on top of `lr-runtime.ts`; no `@ts-nocheck`, no jison runtime. Never hand-edited.          |
| `sparql.jison`                           | `sparqljs@3.7.4` `lib/sparql.jison` | Upstream jison grammar, patched (see below). The source of truth. Every action is a call into `sparql-context.ts`.                     |
| `generate-parser.ts`                     | ours                                | Codegen script: jison is an LR table generator only. `--check` mode verifies `parser.ts` and `turtle-generated.ts` are in sync.        |
| `sparql-context.ts`                      | ours                                | Typed SPARQL parse context and the grammar's semantic actions (AST construction, IRI/prefix resolution, escapes, validation).          |
| `sparql-validate*.ts`, `sparql-scope.ts` | ours                                | The validation pass over the finished AST: scoping, aggregate placement, blank node reuse, builtin arity.                              |
| `term-values.ts`                         | ours                                | Plain-record RDF/JS terms (`namedNodeTerm`, `literalTerm`, ...) the SPARQL AST is built from.                                          |
| `rdf-terms.ts`                           | ours                                | Structural copies of the `@rdfjs/types` term interfaces; the AST's `Term` is `RdfTerm`.                                                |
| `ast.ts`                                 | ours                                | The AST types exported through `./parser`.                                                                                             |
| `turtle.jison`                           | ours                                | RDF 1.2 TriG/Turtle grammar for `LOAD`. jison is used only as an LR table generator for it (see below).                                |
| `turtle-generated.ts`                    | generated from `turtle.jison`       | Typed tables, lexer rules and action switch on top of `lr-runtime.ts`; no `@ts-nocheck`, no jison runtime.                             |
| `lr-runtime.ts`                          | ours                                | Typed LR driver (`LrParser`) and lexer loop (`LrLexer`) both generated parsers extend.                                                 |
| `lexer-dispatch.ts`                      | ours                                | First-character dispatch table for `LrLexer`: per ASCII char, the rules that can begin with it; undeterminable rules are tried always. |
| `turtle-context.ts`                      | ours                                | Typed parse context and the grammar's semantic actions (IRI/prefix resolution, escapes, BCP47, reifier state machine).                 |
| `resolve-iri.ts`                         | ours                                | RFC 3986 relative IRI resolution, shared by both parsers and `IRI()`.                                                                  |
| `iri-characters.ts`                      | ours                                | The characters an IRI can't hold, used by the Turtle parser and `IRI()`.                                                               |
| `local-name.ts`                          | ours                                | Removes `PN_LOCAL_ESC` backslashes from prefixed names, shared by both parsers.                                                        |
| `mod.ts`                                 | ours                                | The maintained wrapper: resets the parse context and runs the generated parser; exports the `Parser` class used by the engine.         |
| `LICENSE`                                | `sparqljs@3.7.4` (MIT)              | Upstream license, required for redistribution.                                                                                         |

The AST's terms are plain records (`term-values.ts`) rather than `DataFactory`
class instances: the AST is a union of record shapes, and the native compiler
(scriptc, issue #221) cannot hold a class instance in such a union. A record
carrying its own `equals` is still a complete RDF/JS term, and AST shapes are
identical to upstream sparqljs - this module is a drop-in replacement for the
`sparqljs` `Parser` export. `COUNT(*)`, `SELECT *` and `DESCRIBE *` hold the
shared wildcard record (`{ termType: "Wildcard", value: "*" }`).

## The typed parsers

jison's runtime is untyped JavaScript (`arguments`, `Object.create`, expando
properties), which cannot be type-checked under `strict` and is rejected by
scriptc (issue #221). Both parsers therefore keep jison only as a table
generator: `generateTypedParserSource` in `generate-parser.ts` reads the
grammar, the SLR tables and the lexer regular expressions from jison and emits
`turtle-generated.ts` as ordinary typed TypeScript. The emitted module extends
`LrParser` / `LrLexer` from `lr-runtime.ts`, and its action `switch` returns
each production's value (the nonterminal-to-type map is `TURTLE_VALUE_TYPES` in
the generator; terminals are `string`). The actions themselves are calls into
`turtle-context.ts`, which owns the typed parse context that `parseTurtleQuads`
resets before each document.

The SPARQL parser works the same way (`SPARQL_VALUE_TYPES`, `sparql-context.ts`,
and `Parser.parse` in `mod.ts` resetting the context before each parse). A
SPARQL value type is a precise AST type (or a small intermediate such as
`QueryFragment` or `ObjectEntry`); EBNF helper nonterminals derive theirs from
the element they repeat. Generation fails if a nonterminal has no declared type.

## The patch (SPARQL 1.2 surface)

The in-repo grammar carries two SPARQL 1.2 additions beyond upstream sparqljs
3.7.4, both applied **in `sparql.jison`** (the grammar source of truth);
`parser.ts` is regenerated from it via `bun run parser:generate`, so the rules
below always match the generated output.

### Direction functions (lexer whitelist)

sparqljs's jison grammar whitelists builtin functions as lexer rules grouped by
arity token (`FUNC_ARITY0/1/2/3`). The grammar productions build `functionCall`
AST nodes generically from the lexed text (lowercased), so extending the
whitelist is a lexer-only change:

| Function                                        | Arity | Rule              | Change                              |
| ----------------------------------------------- | ----- | ----------------- | ----------------------------------- |
| `LANGDIR(literal)`                              | 1     | FUNC_ARITY1 group | added `LANGDIR` **before** `LANG`   |
| `hasLang(term)`                                 | 1     | HASLANG token     | own lexer rule (see below)          |
| `hasLang(langString, language)`                 | 2     | HASLANG token     | own lexer rule (superset extension) |
| `hasLang(simpleLiteral, language, direction)`   | 3     | HASLANG token     | own lexer rule (superset extension) |
| `hasLangDir(term)`                              | 1     | FUNC_ARITY1 group | unary, like `hasLang`               |
| `STRLANGDIR(simpleLiteral, langTag, direction)` | 3     | FUNC_ARITY3 rule  | added `STRLANGDIR` to the `IF` rule |

Two lexer subtleties matter here:

1. **Ordered alternation within a rule.** JavaScript regex alternation is
   first-match, not longest-match. `LANGDIR` must appear before `LANG` (and
   `hasLangDir` before `hasLang`) or the shorter name lexes first and the
   remainder of the input becomes `INVALID`.
2. **Longest match across rules.** The lexer tests rules in order and keeps the
   longest match, so `STRLANGDIR` (FUNC_ARITY3) wins over `STRLANG`
   (FUNC_ARITY2), `hasLangDir` over `hasLang`, and `LANGMATCHES` over `LANG`.
   Existing behavior is unaffected.

**`hasLang` is variadic (its own token).** The published SPARQL 1.2 grammar
(production [141] `BuiltInCall`) defines only the unary `hasLang(term)`;
`hasLang` therefore cannot share a fixed-arity `FUNC_ARITY*` group — a
first-rule tie-break would pin it to whichever group is listed first, making the
other arities unreachable. Instead it lexes as a dedicated `HASLANG` token with
three productions (1, 2, and 3 args). The binary and ternary forms are a
**documented superset extension** (matching the earlier working drafts of the
spec, which had binary/ternary `hasLang`):

- `hasLang(langString, language)` — true iff the term is a literal whose
  language tag equals `language` (case-insensitive).
- `hasLang(simpleLiteral, language, direction)` — true iff the tag also matches
  AND the literal's base direction equals `direction` (canonicalized to
  lowercase, like `rdf:dirLangString`).

The AST stays uniform across arities:
`{ type: "operation", operator:
"haslang", args: [..] }` with 1, 2, or 3
entries. `hasLangDir` is unaffected — longest match keeps it on the
`FUNC_ARITY1` token, so `hasLangDir(...)` never lexes as `hasLang`.

Parse results (AST names are lowercased, matching sparqljs convention):

```ts
LANGDIR("hello"@en)                       -> { type: "functionCall", name: "langdir", args: [..] }
hasLang("hello"@en)                       -> { type: "functionCall", name: "haslang", args: [..] }
hasLang("hello"@en, "en")                 -> { type: "functionCall", name: "haslang", args: [..] }
hasLang("hello"@en--ltr, "en", "ltr")     -> { type: "functionCall", name: "haslang", args: [..] }
hasLangDir("hello"@en--ltr)               -> { type: "functionCall", name: "haslangdir", args: [..] }
STRLANGDIR("hello", "en", "ltr")          -> { type: "functionCall", name: "strlangdir", args: [..] }
```

The unary `hasLang`/`hasLangDir` term tests and `STRLANGDIR`
`(lexicalForm, langTag, baseDirection)` match the published SPARQL 1.2 grammar
(production [141] `BuiltInCall`) exactly — `@traqula/parser-sparql-1-2` accepts
the same forms. The binary/ternary `hasLang` forms are the only superset
deviation; they evaluate only when the engine's evaluator is used (neither
sparqljs nor traqula can parse them).

### RDF 1.2 triple terms, reifiers, and annotations (grammar productions)

Upstream sparqljs already supports the SPARQL-star quoted-triple form
`<< s p o >>` behind its `sparqlStar` option (which this module's `Parser`
enables). The patch adds the SPARQL 1.2 data and reification surface upstream's
grammar cannot express:

| Form                                                      | Parses to                                                                                                                                                                                                                                                                  |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<<( s p o )>>` — data triple term                        | An RDF/JS Quad term marked `tripleTerm: true`; the evaluator treats it as data and never expands it into `rdf:reifies`. Nested triple terms are allowed (`<<( <<( s p o )>> p2 o2 )>>`).                                                                                   |
| `<< s p o ~ r >>` — reified-triple pattern with a reifier | A Quad term carrying a `reifier` term (IRI, blank node, or variable), which the evaluator binds instead of minting a fresh internal reifier.                                                                                                                               |
| `<< s p o >>` — standalone reified-triple pattern         | Expanded at parse time into the single pattern triple `reifier rdf:reifies <<( s p o )>>`; the quoted triple itself stands in for the reifier in the AST, and the evaluator mints a fresh reifier at evaluation time.                                                      |
| annotated triple — `:s :p :o` plus an annotation block    | The property list becomes triples about the reifier of the `~` directly before the block, or else about a reifier quad of its own.                                                                                                                                         |
| reified object — `:s :p :o ~ r`                           | A `~` clause after the object names the triple's reifier (IRI, blank node, or variable; a bare `~` mints a fresh one at evaluation time). Emits the `reifier rdf:reifies <<( s p o )>>` pattern and binds the annotation block directly after it, if any, to that reifier. |
| `VALUES ?t { <<( s p o )>> }`                             | Triple terms are legal data values in `VALUES` blocks.                                                                                                                                                                                                                     |

Annotations and reifiers attach after the object, per SPARQL 1.2 [86]/[111]:

```
Object ::= GraphNode Annotation
Annotation ::= ( Reifier | AnnotationBlock )*
```

Annotation blocks look like `:s :p :o {| :p2 :o2 ; :p3 :o3 |}`, reifiers like
`:s :p :o ~ :r`, and the two combine as `:s :p :o ~ :r {|
:p2 :o2 |}` (fixtures
pos-10/11 and the upstream annotation-reifier-* set). A bare
`<< s p o >> {| ... |}` in subject position stays rejected — the spec grammar
has no subject-position annotation block.

New lexer tokens: `<<(`, `)>>`, and `~`. Triple terms are legal wherever data
terms are — `BIND`/`SELECT` expressions (`<<( s p o )>> AS ?t`), the
`TRIPLE`/`isTRIPLE`/`SUBJECT`/`PREDICATE`/`OBJECT` functions, and
CONSTRUCT/INSERT/DELETE data blocks — all exercised by the W3C SPARQL 1.2
`syntax-triple-terms` fixtures (positive and negative) that gate in CI.

## Upgrading the grammar source

The grammar is the source of truth, and `parser.ts` is generated from it:

1. Copy `lib/sparql.jison` → `sparql.jison` from the target `sparqljs` version.
   Upstream's actions are inline JavaScript: port them into `sparql-context.ts`
   as typed functions and call those from the grammar, and declare every new
   nonterminal in `SPARQL_VALUE_TYPES`.
2. Re-apply the two patch surfaces to `sparql.jison`: the direction-function
   lexer rules and the triple-term/reifier/annotation productions (same rule
   names; verify the grammar's `FUNC_ARITY*` lines and triple-term productions
   if upstream changed).
3. Run `bun run parser:generate` to regenerate `parser.ts`.
4. Update this README's version table, `LICENSE` and `THIRD_PARTY_NOTICES.md`
   (which ships in the package) if upstream changed.

`bun run parser:check` (part of `bun run ci`) fails when `parser.ts` drifts
from `sparql.jison`, so a grammar edit without a regeneration cannot be
committed silently. Generation is deterministic: `parser:generate` runs
`bun fmt` on the emitted module, so regenerating from an unmodified grammar
reproduces the checked-in file byte-for-byte (no format or lint excludes are needed
for the generated files - they are ordinary typed modules with no
`@ts-nocheck`).

## Why pure ESM (and no `parser.cjs`)

The generated parsers are pure ESM TypeScript so the package builds to plain ES
modules and runs in browsers without CJS shims. This also
removes the old Deno V8 bytecode-cache gotcha: `parser.cjs`'s CJS interop could
keep a stale compiled copy alive after regeneration (`--reload` did not clear
it), a maintenance trap that pure ESM does not have.
