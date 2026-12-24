import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveIri } from "./resolve-iri.ts";

/** checkCases resolves `reference -> expected` pairs against one base. */
function checkCases(base: string, cases: Record<string, string>): void {
  for (const [reference, expected] of Object.entries(cases)) {
    assert.equal(
      resolveIri(reference, base),
      expected,
      `<${reference}> against <${base}>`,
    );
  }
}

test("resolveIri: RFC 3986 §5.4.1 normal examples", () => {
  checkCases("http://a/b/c/d;p?q", {
    "g:h": "g:h",
    g: "http://a/b/c/g",
    "./g": "http://a/b/c/g",
    "g/": "http://a/b/c/g/",
    "/g": "http://a/g",
    "//g": "http://g",
    "?y": "http://a/b/c/d;p?y",
    "g?y": "http://a/b/c/g?y",
    "#s": "http://a/b/c/d;p?q#s",
    "g#s": "http://a/b/c/g#s",
    "g?y#s": "http://a/b/c/g?y#s",
    ";x": "http://a/b/c/;x",
    "g;x": "http://a/b/c/g;x",
    "g;x?y#s": "http://a/b/c/g;x?y#s",
    "": "http://a/b/c/d;p?q",
    ".": "http://a/b/c/",
    "./": "http://a/b/c/",
    "..": "http://a/b/",
    "../": "http://a/b/",
    "../g": "http://a/b/g",
    "../..": "http://a/",
    "../../": "http://a/",
    "../../g": "http://a/g",
  });
});

test("resolveIri: RFC 3986 §5.4.2 abnormal examples", () => {
  checkCases("http://a/b/c/d;p?q", {
    "../../../g": "http://a/g",
    "../../../../g": "http://a/g",
    "/./g": "http://a/g",
    "/../g": "http://a/g",
    "g.": "http://a/b/c/g.",
    ".g": "http://a/b/c/.g",
    "g..": "http://a/b/c/g..",
    "..g": "http://a/b/c/..g",
    "./../g": "http://a/b/g",
    "./g/.": "http://a/b/c/g/",
    "g/./h": "http://a/b/c/g/h",
    "g/../h": "http://a/b/c/h",
    "g;x=1/./y": "http://a/b/c/g;x=1/y",
    "g;x=1/../y": "http://a/b/c/y",
    "g?y/./x": "http://a/b/c/g?y/./x",
    "g?y/../x": "http://a/b/c/g?y/../x",
    "g#s/./x": "http://a/b/c/g#s/./x",
    "g#s/../x": "http://a/b/c/g#s/../x",
    "http:g": "http:g",
  });
});

test("resolveIri: a base without a path, or with a slash in its query", () => {
  checkCases("http://h", {
    "": "http://h",
    g: "http://h/g",
    "../g": "http://h/g",
    "?y": "http://h?y",
    "#s": "http://h#s",
  });
  checkCases("http://h?q=/a/b", { g: "http://h/g", "#s": "http://h?q=/a/b#s" });
  checkCases("http://h/a?q#f/g", {
    "": "http://h/a?q",
    "?y": "http://h/a?y",
    "#s": "http://h/a?q#s",
    g: "http://h/g",
  });
});

test("resolveIri: dot segments after a new authority are removed", () => {
  checkCases("http://a/b/c/d;p?q", {
    "//g/a/../b": "http://g/b",
    "//g/./a/..?y": "http://g/?y",
    "//g/../../a": "http://g/a",
  });
});

test("resolveIri: a merged path without a leading slash", () => {
  checkCases("urn:a", {
    "../g": "urn:g",
    "./g": "urn:g",
    ".././../g/.": "urn:g/",
    "..": "urn:",
    ".": "urn:",
  });
  // The RFC steps leave the slash of the segment they remove.
  checkCases("urn:a/b", { "../g": "urn:/g", "x/../../g": "urn:/g" });
});

test("resolveIri: opaque and authority-less bases", () => {
  checkCases("urn:a:b", { "": "urn:a:b", "#s": "urn:a:b#s", g: "urn:g" });
  checkCases("file:///a/b", { "../../g": "file:///g", "//h/g": "file://h/g" });
});

test("resolveIri: empty query and fragment markers are kept", () => {
  checkCases("http://h/a?q", {
    "?": "http://h/a?",
    "#": "http://h/a?q#",
    "g?#": "http://h/g?#",
    "//": "http://",
  });
});

test("resolveIri: normalizes nothing but dot segments", () => {
  checkCases("http://EX.org:80/é/b", {
    "日本/../ü%c3%2E": "http://EX.org:80/é/ü%c3%2E",
    "//É.org": "http://É.org",
    "a//b": "http://EX.org:80/é/a//b",
  });
});

test("resolveIri: an absolute IRI is returned byte for byte", () => {
  const absolute = [
    "http://EX.org",
    "HTTP://e/a/../b/./c",
    "urn:a/../b",
    "http://é/%7e?q#",
    "x-y+z.1:../a",
  ];
  for (const iri of absolute) assert.equal(resolveIri(iri, "http://h/a/"), iri);
});

test("resolveIri: alternating bases don't mix", () => {
  for (let round = 0; round < 2; round++) {
    assert.equal(resolveIri("g", "http://a/b/"), "http://a/b/g");
    assert.equal(resolveIri("g", "http://c/"), "http://c/g");
  }
});
