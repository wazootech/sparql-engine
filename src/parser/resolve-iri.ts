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

function withoutLastSegment(path: string): string {
  return path.slice(0, Math.max(0, path.lastIndexOf("/")));
}

// RFC 3986 §5.2.4 remove_dot_segments.
function removeDotSegments(path: string): string {
  // A dot segment starts the path or follows a slash.
  if (!path.startsWith(".") && !path.includes("/.")) return path;
  let input = path;
  let output = "";
  while (input.length > 0) {
    if (input.startsWith("../")) {
      input = input.slice(3);
    } else if (input.startsWith("./") || input.startsWith("/./")) {
      input = input.slice(2);
    } else if (input === "/.") {
      input = "/";
    } else if (input.startsWith("/../")) {
      input = input.slice(3);
      output = withoutLastSegment(output);
    } else if (input === "/..") {
      input = "/";
      output = withoutLastSegment(output);
    } else if (input === "." || input === "..") {
      input = "";
    } else {
      const nextSlash = input.indexOf("/", 1);
      const segmentEnd = nextSlash === -1 ? input.length : nextSlash;
      output += input.slice(0, segmentEnd);
      input = input.slice(segmentEnd);
    }
  }
  return output;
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
