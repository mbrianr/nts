import { test } from "node:test";
import assert from "node:assert/strict";
import { diffLines } from "../../src/renderer/second-brain/diff";

test("diffLines reports one replacement as one addition and one removal", () => {
  const result = diffLines("a\nb\nc", "a\nB\nc");
  assert.equal(result.additions, 1);
  assert.equal(result.removals, 1);
  assert.deepEqual(
    result.lines.map((line) => line.type),
    ["same", "remove", "add", "same"],
  );
  assert.equal(result.truncated, false);
});

test("diffLines reports an appended section", () => {
  const result = diffLines("a\nb", "a\nb\n## Research update\n\nfinding");
  assert.equal(result.removals, 0);
  assert.ok(result.additions >= 3);
  assert.ok(result.lines.some((line) => line.type === "add" && line.text === "## Research update"));
});

test("identical bodies produce no changes", () => {
  const result = diffLines("same\ntext", "same\ntext");
  assert.equal(result.additions, 0);
  assert.equal(result.removals, 0);
  assert.ok(result.lines.every((line) => line.type === "same"));
});

test("distant unchanged blocks are compressed into a gap", () => {
  const before = Array.from({ length: 20 }, (_, index) => `line ${index}`).join("\n");
  const after = before.replace("line 10", "line ten");
  const result = diffLines(before, after);
  assert.ok(result.lines.some((line) => line.type === "gap"));
  assert.equal(result.additions, 1);
  assert.equal(result.removals, 1);
  assert.ok(result.lines.length < 20);
});

test("CRLF and CR bodies are normalized before diffing", () => {
  const result = diffLines("a\r\nb\r\nc", "a\r\nB\r\nc");
  assert.ok(result.lines.every((line) => !line.text.includes("\r")));
  assert.equal(result.additions, 1);
  assert.equal(result.removals, 1);
});

test("very large pairs use the bounded fallback and mark the result approximate", () => {
  const before = Array.from({ length: 900 }, (_, index) => `before ${index}`).join("\n");
  const after = Array.from({ length: 900 }, (_, index) => `after ${index}`).join("\n");
  const result = diffLines(before, after);
  assert.equal(result.truncated, true);
  assert.equal(result.additions, 900);
  assert.equal(result.removals, 900);
  assert.equal(result.lines.length, 1_800);
});
