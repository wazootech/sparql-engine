import assert from "node:assert/strict";
import { test } from "node:test";
import type { RdfQuad } from "@/parser/rdf-terms.ts";
import { parseTurtleQuads } from "@/parser/turtle-parser.ts";
import { MemoryStream } from "@/store/quad-stream.ts";

const quads = (count: number) =>
  parseTurtleQuads(
    Array.from({ length: count }, (_, i) => `<urn:s${i}> <urn:p> ${i} .`).join(
      "\n",
    ),
  );

const drain = (stream: MemoryStream) =>
  new Promise<RdfQuad[]>((resolve, reject) => {
    const seen: RdfQuad[] = [];
    stream.on("data", (quad) => seen.push(quad as RdfQuad));
    stream.on("end", () => resolve(seen));
    stream.on("error", reject);
  });

test("quad-stream: emits every quad once, in order, and keeps the caller's array", async () => {
  const input = quads(5);
  const copy = [...input];
  assert.deepEqual(await drain(new MemoryStream(input)), copy);
  assert.deepEqual(input, copy);
});

test("quad-stream: reading, iterating and draining continue from the same place", async () => {
  const input = quads(3);
  const stream = new MemoryStream(input);
  assert.equal(stream.read(), input[0]);
  assert.deepEqual([...stream], input.slice(1));
  assert.deepEqual(await drain(stream), input.slice(1));
  assert.equal(stream.read(), null);
});
