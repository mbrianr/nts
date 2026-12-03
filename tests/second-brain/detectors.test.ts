import { test } from "node:test";
import assert from "node:assert/strict";
import { buildIndex } from "../../src/renderer/second-brain/indexer";
import {
  analyzeSources,
  detectDuplicates,
  detectGaps,
  detectStale,
  distillSources,
  findCodeIssues,
  suggestSummaries,
} from "../../src/renderer/second-brain/detectors";
import { makeDoc, makeSource } from "./fixtures";

test("detectDuplicates flags same-title notes without merging them", () => {
  const left = makeDoc(0, {
    id: "note:1",
    noteId: 1,
    title: "Alpha Project",
    folder: "Work",
    text: "# Alpha Project\n\nA short note about the alpha project and its local storage.",
  });
  const right = makeDoc(1, {
    id: "note:2",
    noteId: 2,
    title: "Alpha Project",
    folder: "Archive",
    text: "# Alpha Project\n\nAnother note with a different history but the same title.",
  });
  const index = buildIndex([left, right]);
  assert.ok(index);
  const duplicates = detectDuplicates(index!);
  assert.ok(duplicates.some((item) => item.title.includes("Alpha Project")));
});

test("detectGaps finds wikilinks that have no note", () => {
  const index = buildIndex([
    makeDoc(0, {
      title: "Plan",
      text: "# Plan\n\nSee [[Missing Note]] for the decision and the next step.",
    }),
  ]);
  assert.ok(index);
  const gaps = detectGaps(index!);
  assert.ok(gaps.some((item) => item.title.includes("Missing Note")));
});

test("detectStale flags old versions only when the note looks operational", () => {
  const index = buildIndex([
    makeDoc(0, {
      title: "Legacy setup",
      text: "# Legacy setup\n\nThe deprecated setup from 2020 uses version 1.2. Check the install steps before relying on it.",
    }),
  ]);
  assert.ok(index);
  const stale = detectStale(index!);
  assert.ok(stale.length > 0);
  assert.match(stale[0].detail, /2020/);
});

test("suggestSummaries produces an extractive draft for a long note", () => {
  const context = Array.from({ length: 260 }, (_, index) => `Context sentence ${index} explains the local knowledge workflow.`).join(" ");
  const decisions = Array.from({ length: 220 }, (_, index) => `Decision sentence ${index} records the approved next step.`).join(" ");
  const index = buildIndex([
    makeDoc(0, {
      title: "Long architecture note",
      text: `# Long architecture note\n\n## Context\n\n${context}\n\n## Decisions\n\n${decisions}`,
    }),
  ]);
  assert.ok(index);
  const summaries = suggestSummaries(index!);
  assert.equal(summaries.length, 1);
  assert.match(summaries[0].payload?.draftBody ?? "", /## Summary/);
});

test("distillSources creates a provenance draft but does not create a note", () => {
  const index = buildIndex([makeSource()]);
  assert.ok(index);
  const drafts = distillSources(index!);
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0].kind, "summary");
  assert.match(drafts[0].payload?.draftBody ?? "", /Distilled from conversation/);
  assert.match(drafts[0].payload?.draftBody ?? "", /Imported architecture conversation/);
});

test("analyzeSources connects a related source to a note", () => {
  const note = makeDoc(0, {
    title: "Architecture decisions",
    text: "# Architecture decisions\n\nWe decided to keep the knowledge store local-first and encrypted. The offline sync queue replays note changes after the API returns. Open question: should embeddings be enabled before measuring lexical recall?",
  });
  const source = makeSource({ text: note.text });
  const index = buildIndex([note, source]);
  assert.ok(index);
  const links = analyzeSources(index!);
  assert.ok(links.some((item) => item.agent === "importer"));
});

test("findCodeIssues flags destructive commands", () => {
  const index = buildIndex([
    makeDoc(0, {
      title: "Deployment commands",
      text: "# Deployment commands\n\nRun this when cleaning a test machine:\n\n```bash\nrm -rf /tmp/nts-test\n```",
    }),
  ]);
  assert.ok(index);
  const issues = findCodeIssues(index!);
  assert.ok(issues.some((item) => item.kind === "code" && /risky/i.test(item.title)));
});
