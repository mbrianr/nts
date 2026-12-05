import { test } from "node:test";
import assert from "node:assert/strict";
import { buildIndex, buildIndexIncremental } from "../../src/renderer/second-brain/indexer";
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

test("incremental indexing reuses unchanged documents by content hash", () => {
  const docs = buildCorpus(6);
  const first = buildIndexIncremental(docs, null);
  assert.ok(first);
  assert.equal(first?.reused, 0);
  assert.equal(first?.rebuilt, 6);

  const second = buildIndexIncremental(docs, first!.state);
  assert.ok(second);
  assert.equal(second?.reused, 6);
  assert.equal(second?.rebuilt, 0);
  assert.equal(second?.affected, 0);
  assert.equal(second?.conceptsAffected, 0);
  assert.strictEqual(second?.cache.get("note:2"), first?.cache.get("note:2"));

  const changed = docs.map((doc, index) =>
    index === 0
      ? { ...doc, text: `${doc.text}\n\nA new paragraph adds an unindexed detail.` }
      : doc,
  );
  const third = buildIndexIncremental(changed, second!.state);
  assert.ok(third);
  assert.equal(third?.reused, 5);
  assert.equal(third?.rebuilt, 1);
  assert.equal(third?.index.health.notes, 6);
  assert.notStrictEqual(third?.cache.get("note:1"), second?.cache.get("note:1"));

  const fullAfterChange = buildIndex(changed);
  assert.ok(fullAfterChange);
  assert.deepEqual(third?.index.health, fullAfterChange?.health);
  assert.deepEqual(third?.index.relations, fullAfterChange?.relations);
  assert.deepEqual(third?.index.concepts, fullAfterChange?.concepts);
});

test("incremental indexing does not rescore unrelated notes", () => {
  const isolated = ["alpha", "beta", "gamma", "delta"].map((word, index) =>
    makeDoc(index, {
      title: word,
      tags: [],
      text: `${word} ${word} ${word} ${word} ${word}`,
    }),
  );
  const first = buildIndexIncremental(isolated, null);
  assert.ok(first);
  const edited = isolated.map((doc, index) =>
    index === 0 ? { ...doc, text: `${doc.text} zeta zeta zeta` } : doc,
  );
  const incremental = buildIndexIncremental(edited, first!.state);
  assert.ok(incremental);
  assert.equal(incremental?.reused, 3);
  assert.equal(incremental?.rebuilt, 1);
  assert.equal(incremental?.affected, 1);
  assert.equal(incremental?.conceptsAffected, 1);

  const full = buildIndex(edited);
  assert.ok(full);
  assert.deepEqual(incremental?.index.health, full?.health);
  assert.deepEqual(incremental?.index.relations, full?.relations);
  assert.deepEqual(incremental?.index.concepts, full?.concepts);
});

test("incremental graph matches a full rebuild on a larger corpus", () => {
  const docs = buildCorpus(120);
  const first = buildIndexIncremental(docs, null);
  assert.ok(first);
  const edited = docs.map((doc, index) =>
    index === 7
      ? {
          ...doc,
          text: `${doc.text}\n\nA new section connects the offline sync queue to encrypted snapshots.`,
        }
      : doc,
  );
  const incremental = buildIndexIncremental(edited, first!.state);
  const full = buildIndex(edited);
  assert.ok(incremental);
  assert.ok(full);
  assert.deepEqual(incremental?.index.health, full?.health);
  assert.deepEqual(incremental?.index.relations, full?.relations);
  assert.deepEqual(incremental?.index.concepts, full?.concepts);
  assert.deepEqual(incremental?.index.conceptsByDoc, full?.conceptsByDoc);
});

test("incremental concepts update tags, folders and technology", () => {
  const docs = buildCorpus(40);
  const first = buildIndexIncremental(docs, null);
  assert.ok(first);
  const edited = docs.map((doc, index) =>
    index === 4
      ? {
          ...doc,
          title: `${doc.title} revised`,
          tags: [...doc.tags, "new-taxonomy"],
          folder: "Archive/2026",
          text: `${doc.text}\n\nTypeScript and Electron now document the revised taxonomy.`,
        }
      : doc,
  );
  const incremental = buildIndexIncremental(edited, first!.state);
  const full = buildIndex(edited);
  assert.ok(incremental);
  assert.ok(full);
  assert.deepEqual(incremental?.index.health, full?.health);
  assert.deepEqual(incremental?.index.relations, full?.relations);
  assert.deepEqual(incremental?.index.concepts, full?.concepts);
  assert.deepEqual(incremental?.index.conceptsByDoc, full?.conceptsByDoc);
  assert.ok((incremental?.conceptsAffected ?? 0) < edited.length);
});

test("incremental concepts handle a removed and a new note", () => {
  const docs = buildCorpus(30);
  const first = buildIndexIncremental(docs, null);
  assert.ok(first);
  const edited = [
    ...docs.filter((_, index) => index !== 4),
    makeDoc(99, {
      title: "Replacement taxonomy note",
      tags: ["replacement", "taxonomy"],
      folder: "Archive/Replacement",
      text: "Replacement taxonomy note with TypeScript, Electron and encrypted snapshots.",
    }),
  ];
  const incremental = buildIndexIncremental(edited, first!.state);
  const full = buildIndex(edited);
  assert.ok(incremental);
  assert.ok(full);
  assert.deepEqual(incremental?.index.health, full?.health);
  assert.deepEqual(incremental?.index.relations, full?.relations);
  assert.deepEqual(incremental?.index.concepts, full?.concepts);
  assert.deepEqual(incremental?.index.conceptsByDoc, full?.conceptsByDoc);
});

test("incremental indexing handles an empty corpus", () => {
  const result = buildIndexIncremental([], null);
  assert.ok(result);
  assert.equal(result?.index.health.notes, 0);
  assert.equal(result?.cache.size, 0);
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
