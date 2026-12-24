/**
 * Relative IRI resolution shared by the SPARQL parser, the Turtle parser and
 * the `IRI()` function.
 *
 * SPARQL 1.1 §4.1.1.2 and Turtle §6.3 ask for the basic algorithm of RFC 3986
 * §5.2 and no other normalization. `new URL` normalizes: it percent-encodes
 * non-ASCII characters, lowercases hosts and adds a `/` after a bare host. So
 * the algorithm is written out here.
 */

/** IriComponents are the five RFC 3986 components of an IRI reference. */
interface IriComponents {
  /** scheme includes its `:`. It is empty in a relative reference. */
  scheme: string;
  /** authority includes its `//`. It is undefined when there is none. */
  authority: string | undefined;
  path: string;
  /** query includes its `?`. It is undefined when there is none. */
  query: string | undefined;
  /** fragment includes its `#`. It is empty when there is none. */
  fragment: string;
}

const SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const AFTER_SCHEME = /^(\/\/[^/?#]*)?([^?#]*)(\?[^#]*)?/;

// Splits what follows the scheme into the other four components.
function parseAfterScheme(scheme: string, rest: string): IriComponents {
  // Every part is optional, so this always matches.
  const match = AFTER_SCHEME.exec(rest)!;
  return {
    scheme,
    authority: match[1],
    path: match[2] ?? "",
    query: match[3],
    fragment: rest.slice(match[0].length),
  };
}

// RFC 3986 §5.2.4 remove_dot_segments. The RFC edits its output string at each
// `..`. Here the output is a list of segments, each with the slash before it,
// so the work stays linear in the length of the path.
function removeDotSegments(path: string): string {
  // A dot segment starts the path or follows a slash.
  if (!path.startsWith(".") && !path.includes("/.")) return path;
  const output: string[] = [];
  let start = 0;
  // Only a path without a leading slash can start with a dot segment.
  while (path.startsWith("../", start) || path.startsWith("./", start)) {
    start = path.indexOf("/", start) + 1;
  }
  while (start < path.length) {
    const nextSlash = path.indexOf("/", start + 1);
    const end = nextSlash === -1 ? path.length : nextSlash;
    const segment = path.slice(start, end);
    if (segment === "/..") output.pop();
    if (segment === "/." || segment === "/..") {
      // A dot segment at the end leaves its slash.
      if (end === path.length) output.push("/");
    } else if (segment !== "." && segment !== "..") {
      output.push(segment);
    }
    start = end;
  }
  return output.join("");
}

// RFC 3986 §5.2.3 merge (base path with a relative reference path).
function mergePaths(base: IriComponents, referencePath: string): string {
  if (base.authority !== undefined && base.path === "") {
    return "/" + referencePath;
  }
  return base.path.slice(0, base.path.lastIndexOf("/") + 1) + referencePath;
}

// The last base used, because a document or query resolves against few bases.
let lastBaseIri = "";
let lastBase = parseAfterScheme("", "");

function baseComponents(baseIri: string): IriComponents {
  if (baseIri !== lastBaseIri) {
    const scheme = SCHEME.exec(baseIri)?.[0] ?? "";
    lastBase = parseAfterScheme(scheme, baseIri.slice(scheme.length));
    lastBaseIri = baseIri;
  }
  return lastBase;
}

/** isAbsoluteIri reports whether an IRI reference starts with a scheme. */
export function isAbsoluteIri(iri: string): boolean {
  return SCHEME.test(iri);
}

/**
 * resolveIri resolves an IRI reference against a base IRI (RFC 3986 §5.2). A
 * reference with a scheme is returned unchanged, dot segments included.
 */
export function resolveIri(reference: string, baseIri: string): string {
  if (isAbsoluteIri(reference)) return reference;
  const base = baseComponents(baseIri);
  const { authority, path, query, fragment } = parseAfterScheme("", reference);
  if (authority !== undefined) {
    const target = authority + removeDotSegments(path);
    return base.scheme + target + (query ?? "") + fragment;
  }
  const root = base.scheme + (base.authority ?? "");
  if (path === "") {
    return root + base.path + (query ?? base.query ?? "") + fragment;
  }
  const merged = path.startsWith("/") ? path : mergePaths(base, path);
  return root + removeDotSegments(merged) + (query ?? "") + fragment;
}
