import { test } from "node:test";
import assert from "node:assert/strict";
import {
  EMBEDDING_DIM,
  cosineSimilarity,
  embedDocument,
  embedText,
} from "../../src/renderer/second-brain/embeddings";

test("local embeddings are deterministic, normalised and fixed-size", () => {
  const first = embedText("Encrypted local snapshots keep edits reversible.");
  const second = embedText("Encrypted local snapshots keep edits reversible.");
  assert.equal(first.length, EMBEDDING_DIM);
  assert.deepEqual([...first], [...second]);
  const length = Math.sqrt([...first].reduce((sum, value) => sum + value * value, 0));
  assert.ok(Math.abs(length - 1) < 1e-6);
  assert.equal(embedText("").every((value) => value === 0), true);
});

test("subword features survive a misspelling and shared stems", () => {
  const typo = cosineSimilarity(embedText("configuraton"), embedText("configuration"));
  const stem = cosineSimilarity(embedText("migrations"), embedText("migration"));
  const unrelated = cosineSimilarity(embedText("configuraton"), embedText("banana smoothie"));
  assert.ok(typo > 0.4, `expected a strong subword match, got ${typo}`);
  assert.ok(stem > 0.8, `expected shared-stem similarity, got ${stem}`);
  assert.ok(typo > unrelated, `expected ${typo} > ${unrelated}`);
});

test("document embeddings weight title and tags above the body", () => {
  const titled = embedDocument({ title: "Kubernetes", tags: [], text: "Deployment notes for the cluster." });
  const bodyOnly = embedDocument({ title: "Deployment notes", tags: [], text: "Kubernetes cluster." });
  const query = embedText("kubernetes");
  assert.ok(cosineSimilarity(query, titled) > cosineSimilarity(query, bodyOnly));
  assert.equal(cosineSimilarity(undefined, titled), 0);
});
