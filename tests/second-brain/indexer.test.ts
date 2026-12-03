import { test } from "node:test";
import assert from "node:assert/strict";
import { buildIndex } from "../../src/renderer/second-brain/indexer";
import { search } from "../../src/renderer/second-brain/retrieval";
import { buildCorpus, makeDoc, makeSource } from "./fixtures";

test("buildIndex handles an empty corpus", () => {
  const index = buildIndex([]);
  assert.ok(index);
  assert.equal(index?.health.notes, 0);
  assert.equal(index?.health.sources, 0);
  assert.equal(index?.docs.length, 0);
  assert.equal(index?.chunks.length, 0);
});

test("buildIndex separates notes and sources and builds passages", () => {
  const index = buildIndex([makeDoc(0), makeSource()]);
  assert.ok(index);
  assert.equal(index?.health.notes, 1);
  assert.equal(index?.health.sources, 1);
  assert.ok((index?.chunks.length ?? 0) >= 2);
  assert.equal(index?.byId.get("source:1")?.kind, "source");
});

test("search finds a rankable note and a source scope", () => {
  const index = buildIndex([
    makeDoc(0, {
      title: "Offline sync queue",
      text: "# Offline sync queue\n\nThe offline sync queue replays note changes with hashes and detects conflicts.",
    }),
    makeSource(),
  ]);
  assert.ok(index);
  const noteHits = search(index!, "offline sync queue", { scope: "notes" });
  assert.ok(noteHits.length > 0);
  assert.equal(noteHits[0].doc.id, "note:1");
  const sourceHits = search(index!, "embeddings lexical recall", { scope: "sources" });
  assert.ok(sourceHits.length > 0);
  assert.ok(sourceHits.every((hit) => hit.doc.kind === "source"));
});

test("buildIndex can be cancelled", () => {
  assert.equal(buildIndex([makeDoc(0)], { isCancelled: () => true }), null);
});

test("a 1k-note corpus indexes without losing documents", () => {
  const docs = buildCorpus(1_000);
  const index = buildIndex(docs);
  assert.ok(index);
  assert.equal(index?.docs.length, 1_000);
  assert.equal(index?.health.notes, 1_000);
  assert.ok((index?.chunks.length ?? 0) >= 1_000);
  assert.ok((index?.health.concepts ?? 0) > 0);
  assert.ok((index?.health.words ?? 0) > 1_000);
});
