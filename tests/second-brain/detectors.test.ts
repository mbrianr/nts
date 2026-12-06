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
  suggestConceptFolders,
  suggestFolders,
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

test("suggestFolders files an unfiled note where its relations already live", () => {
  const body = [
    "Local-first storage keeps encrypted snapshots on this device.",
    "The offline sync queue replays note changes after the API returns.",
    "Review keeps every proposal visible until a human approves it.",
  ].join(" ");
  const index = buildIndex([
    makeDoc(0, { id: "note:1", noteId: 1, title: "Storage decisions", folder: "Research", text: `# Storage decisions\n\n${body}` }),
    makeDoc(1, { id: "note:2", noteId: 2, title: "Storage history", folder: "Research", text: `# Storage history\n\n${body}` }),
    makeDoc(2, { id: "note:3", noteId: 3, title: "Storage draft", folder: "", text: `# Storage draft\n\n${body}` }),
  ]);
  assert.ok(index);
  // Relations are index input: the detector must only read the folder of the
  // notes it is told are related, so the assertion does not depend on the
  // lexical score of a three-document corpus.
  index!.relations.set("note:3", [
    { sourceId: "note:3", targetId: "note:1", score: 0.5, shared: ["storage", "snapshot"] },
    { sourceId: "note:3", targetId: "note:2", score: 0.4, shared: ["storage", "offline"] },
  ]);

  const suggestions = suggestFolders(index!);
  const target = suggestions.find((item) => item.title.includes("Storage draft"));
  assert.ok(target, "expected a folder suggestion for the unfiled note");
  assert.equal(target!.kind, "folder");
  assert.equal(target!.payload?.folder, "Research");
  assert.equal(target!.agent, "organizer");
  // The note already filed in Research must not be moved.
  assert.ok(!suggestions.some((item) => item.title.includes("Storage decisions")));
});

test("suggestConceptFolders builds an AI Brain folder from the user's notes only", () => {
  const docs = Array.from({ length: 6 }, (_, index) =>
    makeDoc(index, {
      id: `note:${index + 1}`,
      noteId: index + 1,
      title: `Quasar note ${index + 1}`,
      // One AI Brain note must never feed the cluster; a filed user note may.
      folder: index === 0 ? "AI Brain/Research" : index === 1 ? "Work" : "",
      text: `# Quasar note ${index + 1}\n\nQuasar.`,
    }),
  );
  const index = buildIndex(docs);
  assert.ok(index);
  const userDocs = index!.docs
    .filter((doc) => !doc.folder.includes("AI Brain"))
    .map((doc) => doc.id);
  assert.equal(userDocs.length, 5);
  // Concepts are index input; the detector only clusters what it is given.
  index!.concepts.set("concept:quasar", {
    id: "concept:quasar",
    label: "quasar",
    kind: "concept",
    docIds: index!.docs.map((doc) => doc.id),
    mentions: 20,
  });

  const suggestions = suggestConceptFolders(index!);
  assert.equal(suggestions.length, 1);
  assert.equal(suggestions[0].kind, "cluster");
  assert.equal(suggestions[0].payload?.folder, "Quasar");
  assert.deepEqual([...(suggestions[0].payload?.docIds ?? [])].sort(), [...userDocs].sort());
  assert.ok(!suggestions[0].payload?.docIds?.includes("note:1"), "AI Brain notes are the output side");
  assert.equal(suggestions[0].payload?.draftTitle, "Concept — quasar");
  assert.ok(suggestions[0].payload?.draftBody?.includes("[[Quasar note 2]]"));
});

test("suggestConceptFolders stays quiet below four notes", () => {
  const index = buildIndex(
    Array.from({ length: 3 }, (_, position) =>
      makeDoc(position, {
        id: `note:${position + 1}`,
        noteId: position + 1,
        title: `Orbit ${position + 1}`,
        folder: "",
        text: `# Orbit ${position + 1}\n\nOrbit scheduling keeps the knowledge sweep predictable.`,
      }),
    ),
  );
  assert.ok(index);
  index!.concepts.set("concept:orbit", {
    id: "concept:orbit",
    label: "orbit",
    kind: "concept",
    docIds: index!.docs.map((doc) => doc.id),
    mentions: 9,
  });
  assert.equal(suggestConceptFolders(index!).length, 0);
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
