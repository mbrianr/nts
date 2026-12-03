import { test } from "node:test";
import assert from "node:assert/strict";
import { buildIndex } from "../../src/renderer/second-brain/indexer";
import {
  buildResearchBrief,
  buildResearchUpdateContent,
  createResearchTask,
  noteDraftFromResult,
  taskFromSuggestion,
} from "../../src/renderer/second-brain/research";
import { contentHash } from "../../src/renderer/second-brain/text";
import type { Suggestion } from "../../src/renderer/second-brain/types";
import { makeDoc } from "./fixtures";

const fixedTask = { objective: "Compare storage options", createdAt: Date.UTC(2026, 11, 3) };

test("append keeps the original body and adds dated provenance", () => {
  const after = buildResearchUpdateContent("Original body\n", "New finding", "append", fixedTask);
  assert.match(after, /^Original body/);
  assert.match(after, /## Research update — 2026-12-03/);
  assert.match(after, /> From research brief “Compare storage options”/);
  assert.match(after, /New finding/);
  assert.ok(after.endsWith("\n"));
});

test("append works on an empty note without leading blank lines", () => {
  const after = buildResearchUpdateContent("", "New finding", "append", fixedTask);
  assert.ok(after.startsWith("## Research update"));
  assert.ok(!after.startsWith("\n"));
});

test("replace returns only the new result", () => {
  const after = buildResearchUpdateContent("Original body", "Complete rewrite", "replace", fixedTask);
  assert.equal(after, "Complete rewrite\n");
  assert.ok(!after.includes("Original body"));
});

test("a proposal's before hash detects a changed note", () => {
  const before = "Original body";
  const baseHash = contentHash(before);
  assert.equal(contentHash(before), baseHash);
  assert.notEqual(contentHash(`${before}\nunstored edit`), baseHash);
});

test("createResearchTask trims input and caps context", () => {
  const task = createResearchTask({
    objective: "  Research objective  ",
    questions: ["  First?  ", ""],
    context: "x".repeat(7_000),
  });
  assert.equal(task.objective, "Research objective");
  assert.deepEqual(task.questions, ["First?"]);
  assert.equal(task.context.length, 6_000);
  assert.equal(task.status, "queued");
  assert.equal(task.priority, "normal");
  assert.match(task.brief, /Research objective/);
});

test("buildResearchBrief includes the context and explicit rules", () => {
  const brief = buildResearchBrief({
    objective: "Verify a claim",
    questions: ["Which source is authoritative?"],
    context: "The note claims X.",
    originTitle: "Claim note",
  });
  assert.match(brief, /# Research brief: Verify a claim/);
  assert.match(brief, /## Context from the knowledge base/);
  assert.match(brief, /Origin: Claim note/);
  assert.match(brief, /Do not invent sources/);
  assert.match(brief, /NTS will store the result as a draft/);
});

test("noteDraftFromResult preserves questions and the origin wikilink", () => {
  const task = createResearchTask({
    objective: "Draft the result",
    questions: ["What changed?"],
    context: "Context",
    originTitle: "Origin note",
  });
  const draft = noteDraftFromResult(task, "The result");
  assert.match(draft, /# Research — Draft the result/);
  assert.match(draft, /## Questions/);
  assert.match(draft, /\[\[Origin note\]\]/);
  assert.match(draft, /The result/);
});

test("taskFromSuggestion uses the indexed note as context and origin", () => {
  const doc = makeDoc(0, { id: "note:7", title: "Indexed note", text: "Indexed body with context." });
  const index = buildIndex([doc]);
  assert.ok(index);
  const suggestion: Suggestion = {
    id: "s1",
    kind: "gap",
    agent: "researcher",
    docId: "note:7",
    title: "Research this",
    detail: "detail",
    evidence: [],
    confidence: 0.5,
    status: "open",
    createdAt: 1,
    payload: { questions: ["What next?"] },
  };
  const task = taskFromSuggestion(suggestion, index!);
  assert.equal(task.objective, "Research this");
  assert.equal(task.originDocId, "note:7");
  assert.equal(task.originTitle, "Indexed note");
  assert.equal(task.context, "Indexed body with context.");
  assert.deepEqual(task.questions, ["What next?"]);
});
