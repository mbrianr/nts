import { test } from "node:test";
import assert from "node:assert/strict";
import {
  contentHash,
  extractWikiLinks,
  fold,
  inspectDocument,
  markdownToPlain,
  redactSecrets,
  tokenize,
} from "../../src/renderer/second-brain/text";

test("fold removes accents and case without touching the underlying words", () => {
  assert.equal(fold("Información y Diseño"), "informacion y diseno");
  assert.equal(fold("ÑANDÚ"), "nandu");
});

test("tokenize canonicalizes simple plurals and preserves technical terms", () => {
  const tokens = tokenize("Snapshots, proposals, APIs and SQLite");
  assert.ok(tokens.includes("snapshot"));
  assert.ok(tokens.includes("proposal"));
  assert.ok(tokens.includes("api"));
  assert.ok(tokens.includes("sqlite"));
});

test("markdownToPlain strips frontmatter, code and link syntax", () => {
  const plain = markdownToPlain(
    ["---", "title: Secret", "---", "# Heading", "", "[Link](https://example.com) and `code`", "```ts", "const x = 1;", "```", "## Tail"].join(
      "\n",
    ),
  );
  assert.ok(!plain.includes("title: Secret"));
  assert.ok(!plain.includes("const x"));
  assert.ok(plain.includes("Heading"));
  assert.ok(plain.includes("Link"));
  assert.ok(plain.includes("Tail"));
});

test("extractWikiLinks supports bracketed links and @ mentions", () => {
  const links = extractWikiLinks("See [[One]] and [[Two|alias]], then @Three and @\"Four Five\".");
  assert.deepEqual(links, ["One", "Two", "Three", "Four Five"]);
});

test("redactSecrets removes credential-shaped strings", () => {
  const secret = `sk-${"a".repeat(24)}`;
  const result = redactSecrets(`token=${secret}\nAuthorization: Bearer ${"b".repeat(24)}`);
  assert.ok(result.count >= 2);
  assert.ok(!result.text.includes(secret));
  assert.ok(result.labels.includes("API KEY"));
});

test("contentHash is stable and ignores markdown emphasis", () => {
  assert.equal(contentHash("Hello **world**"), contentHash("Hello world"));
  assert.notEqual(contentHash("Hello world"), contentHash("Hello worlds"));
});

test("inspectDocument reports structure and completeness", () => {
  const snapshot = inspectDocument("# Title\n\nA paragraph with enough words to be counted.\n\n## Section\n\n[[Other]]");
  assert.equal(snapshot.headingCount, 2);
  assert.equal(snapshot.linkCount, 1);
  assert.ok(snapshot.wordCount > 5);
  assert.ok(snapshot.completeness >= 0 && snapshot.completeness <= 1);
});
