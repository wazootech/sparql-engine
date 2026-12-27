import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { RdfTerm } from "@/parser/rdf-terms.ts";
import type { PathEntry, PathPair } from "@/evaluator/path-types.ts";
import type { TermBinding } from "@/evaluator/join-bindings.ts";
import {
  getQueryVarName,
  hasQueryVar,
  isQueryVar,
  matchPatternTerm,
} from "@/evaluator/scan-entry.ts";
import type { Term as SparqlTerm } from "@/parser/sparql-parser.ts";
import { sameRdfTerm, sparqlTermToRdfTerm } from "@/term/mod.ts";

/** isOpenTripleTerm reports whether an end is a triple term with a variable in it. */
function isOpenTripleTerm(end: SparqlTerm): boolean {
  return end.termType === "Quad" && hasQueryVar(end);
}

/**
 * matchPair matches a pair with both ends of a path, and binds the variables
 * inside a triple term as a plain pattern does. It returns null for no match.
 */
export function matchPair(
  { subject, object }: PathEntry,
  pair: PathPair,
  binding: TermBinding,
): TermBinding | null {
  const matched = matchPatternTerm(subject, pair.subject, binding);
  return matched === null
    ? null
    : matchPatternTerm(object, pair.object, matched);
}

/**
 * joinPathPattern joins the current bindings against a property-path entry:
 * each binding resolves its subject/object positions and keeps every pair
 * consistent with them, extending the binding with the pair's terms. This
 * array form is the eager path (single-pattern BGPs and the synchronous
 * EXISTS hooks); the lazy BGP chain uses joinPathPatternLazy.
 */
export function joinPathPattern(
  currentBindings: TermBinding[],
  entry: PathEntry,
  limits?: ExecutionLimits,
): TermBinding[] {
  const { subject, object, pairs } = entry;
  const subjectIsVariable = isQueryVar(subject);
  const objectIsVariable = isQueryVar(object);
  const subjectName = getQueryVarName(subject);
  const objectName = getQueryVarName(object);
  const isOpen = isOpenTripleTerm(subject) || isOpenTripleTerm(object);
  const nextBindings: TermBinding[] = [];

  for (const binding of currentBindings) {
    limits?.countComparisons(binding, pairs.length);
    for (const pair of pairs) {
      if (isOpen) {
        const row = matchPair(entry, pair, binding);
        if (row !== null) {
          limits?.countRow(row);
          nextBindings.push(row);
        }
        continue;
      }
      // Each endpoint is either bound in this solution or constant in the
      // pattern, and the two cases stay in separate branches. Folding them
      // into one `RdfTerm | undefined` local (a ternary over an unbound read)
      // hands the native compiler (scriptc) an undefined value in a union
      // slot, which aborts the build at runtime.
      if (subjectIsVariable) {
        const boundSubject: RdfTerm | undefined = binding[subjectName];
        if (
          boundSubject !== undefined &&
          !sameRdfTerm(pair.subject, boundSubject)
        ) {
          continue;
        }
      } else if (!sameRdfTerm(pair.subject, sparqlTermToRdfTerm(subject))) {
        continue;
      }
      if (objectIsVariable) {
        const boundObject: RdfTerm | undefined = binding[objectName];
        if (
          boundObject !== undefined &&
          !sameRdfTerm(pair.object, boundObject)
        ) {
          continue;
        }
      } else if (!sameRdfTerm(pair.object, sparqlTermToRdfTerm(object))) {
        continue;
      }
      const newBinding = { ...binding };
      let valid = true;
      if (subjectIsVariable) {
        const existing: RdfTerm | undefined = newBinding[subjectName];
        if (existing !== undefined && !sameRdfTerm(existing, pair.subject)) {
          valid = false;
        } else {
          newBinding[subjectName] = pair.subject;
        }
      }
      if (valid && objectIsVariable) {
        const existing: RdfTerm | undefined = newBinding[objectName];
        if (existing !== undefined && !sameRdfTerm(existing, pair.object)) {
          valid = false;
        } else {
          newBinding[objectName] = pair.object;
        }
      }
      if (valid) {
        limits?.countRow(newBinding);
        nextBindings.push(newBinding);
      }
    }
  }

  return nextBindings;
}

/**
 * joinPathPatternLazy is the generator form of joinPathPattern (issue #74
 * lazy slice): property paths stream inside the lazy BGP chain, so a path
 * pattern emits extended bindings one at a time.
 */
export function* joinPathPatternLazy(
  currentBindings: Iterable<TermBinding>,
  entry: PathEntry,
): Generator<TermBinding> {
  const { subject, object, pairs } = entry;
  const subjectIsVariable = isQueryVar(subject);
  const objectIsVariable = isQueryVar(object);
  const subjectName = getQueryVarName(subject);
  const objectName = getQueryVarName(object);
  const isOpen = isOpenTripleTerm(subject) || isOpenTripleTerm(object);

  for (const binding of currentBindings) {
    for (const pair of pairs) {
      if (isOpen) {
        const row = matchPair(entry, pair, binding);
        if (row !== null) yield row;
        continue;
      }
      // Same branch split as joinPathPattern: an unbound variable read never
      // reaches a union-typed local, which scriptc cannot represent.
      if (subjectIsVariable) {
        const boundSubject: RdfTerm | undefined = binding[subjectName];
        if (
          boundSubject !== undefined &&
          !sameRdfTerm(pair.subject, boundSubject)
        ) {
          continue;
        }
      } else if (!sameRdfTerm(pair.subject, sparqlTermToRdfTerm(subject))) {
        continue;
      }
      if (objectIsVariable) {
        const boundObject: RdfTerm | undefined = binding[objectName];
        if (
          boundObject !== undefined &&
          !sameRdfTerm(pair.object, boundObject)
        ) {
          continue;
        }
      } else if (!sameRdfTerm(pair.object, sparqlTermToRdfTerm(object))) {
        continue;
      }
      const newBinding = { ...binding };
      let valid = true;
      if (subjectIsVariable) {
        const existing: RdfTerm | undefined = newBinding[subjectName];
        if (existing !== undefined && !sameRdfTerm(existing, pair.subject)) {
          valid = false;
        } else {
          newBinding[subjectName] = pair.subject;
        }
      }
      if (valid && objectIsVariable) {
        const existing: RdfTerm | undefined = newBinding[objectName];
        if (existing !== undefined && !sameRdfTerm(existing, pair.object)) {
          valid = false;
        } else {
          newBinding[objectName] = pair.object;
        }
      }
      if (valid) {
        yield newBinding;
      }
    }
  }
}
