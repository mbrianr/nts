import { test } from "node:test";
import assert from "node:assert/strict";
import { buildIndex } from "../../src/renderer/second-brain/indexer";
import { planVault, plannerScope } from "../../src/renderer/second-brain/planner";
import { buildPlanPrompt, parseModelPlan } from "../../src/renderer/second-brain/planning";
import { makeDoc } from "./fixtures";

test("planVault reads every note outside AI Brain and proposes only for them", () => {
  const docs = Array.from({ length: 6 }, (_, index) =>
    makeDoc(index, {
      id: `note:${index + 1}`,
      noteId: index + 1,
      title: `Quasar note ${index + 1}`,
      // The last note is AI output: it must never be planned over.
      folder: index === 5 ? "AI Brain/Ideas" : index === 0 ? "Work" : "",
      text: `# Quasar note ${index + 1}\n\nQuasar orchestration. See [[Missing quasar]].`,
    }),
  );
  const index = buildIndex(docs);
  assert.ok(index);
  index!.concepts.set("concept:quasar", {
    id: "concept:quasar",
    label: "quasar",
    kind: "concept",
    docIds: index!.docs.map((doc) => doc.id),
    mentions: 12,
  });

  const suggestions = planVault(index!);
  for (const item of suggestions) {
    const doc = index!.byId.get(item.docId);
    assert.ok(doc, `suggestion ${item.title} points at an indexed note`);
    assert.ok(!doc!.folder?.startsWith("AI Brain"), "AI Brain notes are out of scope");
  }

  const scope = plannerScope(index!);
  assert.equal(scope.length, 5);
  assert.ok(!scope.includes("note:6"));
});

test("planVault stays quiet when everything lives inside AI Brain", () => {
  const index = buildIndex(
    Array.from({ length: 4 }, (_, position) =>
      makeDoc(position, {
        id: `note:${position + 1}`,
        noteId: position + 1,
        title: `Orbit ${position + 1}`,
        folder: "AI Brain/Research",
        text: `# Orbit ${position + 1}\n\nOrbit scheduling.`,
      }),
    ),
  );
  assert.ok(index);
  assert.deepEqual(planVault(index!), []);
});

test("buildPlanPrompt fences user notes and skips AI Brain", () => {
  const docs = Array.from({ length: 5 }, (_, index) =>
    makeDoc(index, {
      id: `note:${index + 1}`,
      noteId: index + 1,
      title: `Quasar note ${index + 1}`,
      folder: index === 4 ? "AI Brain/Research" : "Work",
      text: `# Quasar note ${index + 1}\n\nQuasar scheduling keeps the sweep predictable.`,
    }),
  );
  const index = buildIndex(docs);
  assert.ok(index);
  index!.concepts.set("concept:quasar", {
    id: "concept:quasar",
    label: "quasar",
    kind: "concept",
    docIds: index!.docs.map((doc) => doc.id),
    mentions: 8,
  });

  const context = buildPlanPrompt(index!, "AI Brain");
  assert.ok(context);
  assert.equal(context!.noteCount, 4);
  assert.ok(context!.prompt.includes("Missing notes"));
  assert.ok(context!.prompt.includes("quasar"));
  assert.ok(context!.prompt.includes("<<<NOTE 1"));
  assert.ok(!context!.prompt.includes("AI Brain/Research"));
  assert.ok(!context!.prompt.includes("Quasar note 5"));
});

test("parseModelPlan keeps Markdown and rejects malformed output", () => {
  const plan = "# Plan — 2026-01-01\n\n## Topics\n\n- **quasar** — storage notes\n\n## Next actions\n\n- File the notes.";
  assert.equal(parseModelPlan(`\`\`\`markdown\n${plan}\n\`\`\``), plan);
  assert.equal(parseModelPlan("too short"), null);
  assert.equal(parseModelPlan("# Only a title and nothing else to see here"), null);
});
