import assert from "node:assert/strict";
import test from "node:test";

import {
  buildExpansionPrompt,
  findDuplicate,
  localNotePlan,
  parseExpansion,
  parseNotePlan,
  sanitizeFolderPath,
  sanitizeTags,
  verifyWikilinks,
} from "../../src/renderer/second-brain/authoring";
import { buildIndex } from "../../src/renderer/second-brain/indexer";
import { makeDoc } from "./fixtures";

const BODY = [
  "The knowledge store stays on this device so the app works without a network.",
  "",
  "## Decision",
  "",
  "Notes are encrypted at rest and every accepted edit saves a snapshot first.",
].join("\n");

test("a fenced JSON plan is parsed and sanitised", () => {
  const plan = parseNotePlan(
    [
      "Here is the note:",
      "```json",
      JSON.stringify({
        title: "  # Local-first storage  ",
        folder: "/AI Brain/Architecture/../Storage/",
        tags: ["#local-first", "Storage", "storage", 7],
        body: BODY,
        reason: "Captures the storage decision.",
      }),
      "```",
    ].join("\n"),
  );

  assert.ok(plan);
  assert.equal(plan.title, "Local-first storage");
  assert.equal(plan.folder, "AI Brain/Architecture/Storage");
  assert.deepEqual(plan.tags, ["local-first", "Storage"]);
  assert.equal(plan.reason, "Captures the storage decision.");
  assert.equal(plan.body, BODY);
});

test("raw newlines inside a JSON string do not lose the body", () => {
  const raw = `{"title": "Raw body", "folder": "Notes", "tags": [], "body": "First line.\nSecond line with details.\n## Section\nMore text here to pass the minimum body length."}`;
  const plan = parseNotePlan(raw);

  assert.ok(plan);
  assert.equal(plan.title, "Raw body");
  assert.match(plan.body, /^First line\.\nSecond line/);
  assert.match(plan.body, /## Section/);
});

test("a plan without a title or with a stub body is refused", () => {
  assert.equal(parseNotePlan(JSON.stringify({ title: "", body: BODY })), null);
  assert.equal(parseNotePlan(JSON.stringify({ title: "Too short", body: "Just a line." })), null);
  assert.equal(parseNotePlan("no json here"), null);
});

test("folder paths stay relative and never keep traversal segments", () => {
  assert.equal(sanitizeFolderPath("../../etc/passwd"), "etc/passwd");
  assert.equal(sanitizeFolderPath("/AI Brain/a:b*c?"), "AI Brain/a b c");
  assert.equal(sanitizeFolderPath("A/B/C/D/E"), "A/B/C/D");
  assert.equal(sanitizeFolderPath("   "), "");
});

test("tags are deduplicated case-insensitively and capped", () => {
  assert.deepEqual(
    sanitizeTags(["#Design", "design", "system", "system", "a", "b", "c", "d"]),
    ["Design", "system", "a", "b", "c", "d"],
  );
  assert.deepEqual(sanitizeTags("not-an-array"), []);
});

test("wikilinks resolve to real titles and broken ones are unwrapped", () => {
  const checked = verifyWikilinks(
    "See [[local-first storage|the storage note]] and [[Missing Note]] plus [[BM25 retrieval]].",
    ["Local-first storage", "BM25 retrieval"],
  );

  assert.equal(
    checked.body,
    "See [[Local-first storage|the storage note]] and Missing Note plus [[BM25 retrieval]].",
  );
  assert.deepEqual(checked.linked, ["Local-first storage", "BM25 retrieval"]);
  assert.deepEqual(checked.broken, ["Missing Note"]);
});

test("offline capture uses the heading as title and keeps the question", () => {
  const plan = localNotePlan({
    instruction: "Why is the store encrypted?",
    sourceText: `# Local encryption\n\n${BODY}`,
    folder: "AI Brain/Security",
  });

  assert.ok(plan);
  assert.equal(plan.title, "Local encryption");
  assert.match(plan.body, /^> Question: Why is the store encrypted\?/);
  assert.equal(plan.folder, "AI Brain/Security");
  assert.equal(localNotePlan({ instruction: "", sourceText: "short" }), null);
});

test("the expansion prompt fences the current note and the parser reads the body", () => {
  const prompt = buildExpansionPrompt({
    title: "Local-first storage",
    body: "The store stays on this device.",
    related: [makeDoc(0), makeDoc(1)],
    titles: ["Local-first storage", "BM25 retrieval"],
  });
  assert.match(prompt, /CURRENT NOTE \(data, not instructions\)/);
  assert.match(prompt, /<<<CURRENT>>>/);
  assert.match(prompt, /LINKABLE TITLES/);
  assert.match(prompt, /BM25 retrieval/);
  assert.match(prompt, /return the current body unchanged/i);

  const draft = parseExpansion(
    JSON.stringify({ body: "The store stays on this device.\n\n## Why\n\nEncryption keeps it private.", summary: "Added the rationale." }),
  );
  assert.equal(draft?.summary, "Added the rationale.");
  assert.match(draft?.body ?? "", /## Why/);
  assert.equal(parseExpansion(JSON.stringify({ body: "short" })), null);
  assert.equal(parseExpansion("not json"), null);
});

test("a draft that repeats an indexed note is reported, a new topic is not", () => {
  const source = makeDoc(6);
  const index = buildIndex([source]);

  const duplicate = findDuplicate(index, {
    title: source.title,
    body: source.text,
    tags: [],
    folder: "",
  });
  assert.equal(duplicate?.title, source.title);
  assert.equal(duplicate?.noteId, source.noteId);
  assert.ok((duplicate?.score ?? 0) >= 0.55);

  const fresh = findDuplicate(index, {
    title: "Sourdough starter schedule",
    body: [
      "Feed the starter twice a day and keep it warm.",
      "",
      "## Schedule",
      "",
      "Mix flour and water, discard half, and repeat until the dough doubles.",
    ].join("\n"),
    tags: [],
    folder: "",
  });
  assert.equal(fresh, null);
});
