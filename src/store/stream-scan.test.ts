import type { PatternConstants } from "@/evaluator/match-terms.ts";
import { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import type { RdfQuad, RdfSource } from "@/parser/rdf-terms.ts";
import { MemoryStream } from "@/store/quad-stream.ts";
import { StreamScan } from "@/store/stream-scan.ts";
import { DataFactory } from "@/term/mod.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

/* A scan pauses, reads on, and is always closed if it does not end. */

const iri = (name: string) => DataFactory.namedNode(`http://e/${name}`);
const quads = Array.from({ length: 10 }, (_, index) =>
  DataFactory.quad(iri(`s${index}`), iri("p"), iri("o")),
);
const constants: PatternConstants = {
  subject: null,
  predicate: iri("p"),
  object: null,
  graph: DataFactory.defaultGraph(),
};

/** Watched is a stream that tells whether it was closed. */
class Watched extends MemoryStream {
  public closed = false;
  public override destroy(): void {
    this.closed = true;
    super.destroy();
  }
}

/** watched is a store that keeps the streams it opened. */
function watched(make = () => new Watched(quads)) {
  const streams: Watched[] = [];
  const match = () => {
    const stream = make();
    streams.push(stream);
    return stream;
  };
  return { store: { match } as RdfSource<RdfQuad>, streams };
}

/** cannotPause is a stream that has only what RDF/JS requires, and destroy(). */
const cannotPause = () =>
  Object.assign(new Watched(quads), { pause: undefined, resume: undefined });

test("a scan reads on where it paused", async () => {
  const { store, streams } = watched();
  const scan = new StreamScan(store, constants, null, 1000);
  await scan.readTo(4);
  assert.equal(scan.quads.length, 4);
  await scan.readTo(3);
  assert.equal(scan.quads.length, 4);
  await scan.readTo(10);
  assert.deepEqual([scan.quads.length, scan.done], [10, false]);
  await scan.readTo(11);
  assert.deepEqual(scan.quads, quads);
  assert.equal(scan.done, true);
  scan.close();
  assert.deepEqual(
    streams.map(({ closed }) => closed),
    [false],
  );
});

test("callers that ask at the same time share one read", async () => {
  const { store, streams } = watched();
  const scan = new StreamScan(store, constants, null, 1000);
  await Promise.all([scan.readTo(3), scan.readTo(6)]);
  assert.equal(scan.quads.length, 6);
  assert.equal(streams.length, 1);
});

test("a stream that cannot pause is closed, and then read in full", async () => {
  const { store, streams } = watched(cannotPause as () => Watched);
  const scan = new StreamScan(store, constants, null, 1000);
  await scan.readTo(4);
  assert.equal(streams[0].closed, true);
  await scan.readTo(5);
  assert.deepEqual(scan.quads, quads);
  assert.equal(streams.length, 2);
});

test("close, a limit, an abort and an error end a paused scan", async () => {
  const closing = watched();
  const closed = new StreamScan(closing.store, constants, null, 1000);
  await closed.readTo(4);
  closed.close();
  assert.equal(closing.streams[0].closed, true);

  const limiting = watched();
  const limited = new StreamScan(limiting.store, constants, null, 1000, {
    countScan: () => {},
    countScannedQuad: () => {
      if (limited.quads.length === 6) throw new Error("limit");
    },
  } as unknown as ExecutionLimits);
  await limited.readTo(4);
  await assert.rejects(limited.readTo(8), /limit/);
  assert.equal(limiting.streams[0].closed, true);
  await assert.rejects(limited.readTo(9), /limit/);

  const aborting = watched();
  const controller = new AbortController();
  const limits = new ExecutionLimits({
    signal: controller.signal,
    defaultTimeoutMs: 1000,
  });
  const aborted = new StreamScan(aborting.store, constants, null, 1000, limits);
  await aborted.readTo(4);
  controller.abort();
  assert.equal(aborting.streams[0].closed, true);

  const failing = watched();
  const failed = new StreamScan(failing.store, constants, null, 1000);
  await failed.readTo(4);
  failing.streams[0].emit("error", new Error("lost"));
  await assert.rejects(failed.readTo(8), /lost/);
});
