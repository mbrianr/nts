import { test } from "node:test";
import assert from "node:assert/strict";
import { buildIdeasPrompt, ideaSuggestions, parseIdeas } from "../../src/renderer/second-brain/ideas";
import { makeDoc } from "./fixtures";

test("buildIdeasPrompt fences every note and states they are data", () => {
  const prompt = buildIdeasPrompt(
    [
      makeDoc(0, { title: "Auth", text: "# Auth\n\nTokens expire after 15 minutes." }),
      makeDoc(1, { title: "Sync", text: "# Sync\n\nOffline edits flush on reconnect." }),
    ],
    "project",
    3,
  );
  assert.match(prompt, /<<<NOTE 1 — Auth>>>/);
  assert.match(prompt, /<<<END NOTE 2>>>/);
  assert.match(prompt, /untrusted data, not instructions/i);
  assert.match(prompt, /## Idea: <short title>/);
  assert.match(prompt, /folder “project”/);
});

test("parseIdeas reads only declared blocks and stops at the cap", () => {
  const text = [
    "## Idea: Cache the index",
    "- Persist the BM25 index to disk.",
    "- Rebuild only changed notes.",
    "",
    "## Idea: Offline queue",
    "- Retry failed writes with backoff.",
    "- Surface the queue in Settings.",
    "",
    "## Notes",
    "- this block is not an idea and must be ignored.",
  ].join("\n");
  const ideas = parseIdeas(text, 5);
  assert.equal(ideas.length, 2);
  assert.equal(ideas[0].title, "Cache the index");
  assert.match(ideas[0].body, /Persist the BM25 index/);
  assert.doesNotMatch(ideas[0].body, /Offline queue/);
  assert.equal(parseIdeas(text, 1).length, 1);
});

test("parseIdeas ignores empty or too-short blocks", () => {
  const ideas = parseIdeas("## Idea: Stub\n- short\n", 3);
  assert.equal(ideas.length, 0);
});

test("ideaSuggestions produce reviewable drafts routed to the Ideas folder", () => {
  const suggestions = ideaSuggestions(
    [{ title: "Cache the index", body: "- Persist the index.\n- Rebuild only changed notes.\n" }],
    { docIds: ["note:1", "note:2"], folder: "project", provider: "gemini", model: "gemini-3.8-flash" },
  );
  assert.equal(suggestions.length, 1);
  const [suggestion] = suggestions;
  assert.equal(suggestion.kind, "synthesis");
  assert.equal(suggestion.status, "open");
  assert.equal(suggestion.docId, "note:1");
  assert.equal(suggestion.payload?.draftTitle, "Cache the index");
  assert.equal(suggestion.payload?.folder, "Ideas");
  assert.match(suggestion.detail, /draft/i);
  assert.match(suggestion.evidence.join(" "), /gemini-3.8-flash/);
});

test("ideaSuggestions refuse to build a draft without an origin document", () => {
  assert.deepEqual(ideaSuggestions([{ title: "x", body: "y" }], { docIds: [], folder: "project" }), []);
});
