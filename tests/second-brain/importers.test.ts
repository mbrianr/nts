import { test } from "node:test";
import assert from "node:assert/strict";
import { parseImportedFile, sliceSource } from "../../src/renderer/second-brain/importers";

const CHATGPT_EXPORT = JSON.stringify([
  {
    title: "NTS architecture",
    create_time: 1_700_000_000,
    mapping: {
      system: {
        message: {
          author: { role: "system" },
          content: { parts: ["You are a helpful assistant."] },
          create_time: 1_700_000_000,
        },
      },
      first: {
        message: {
          author: { role: "user" },
          content: { parts: ["Should notes live in SQLite?"] },
          create_time: 1_700_000_002,
        },
      },
      second: {
        message: {
          author: { role: "assistant" },
          content: { parts: ["Yes, with a local index and a hash column."] },
          create_time: 1_700_000_004,
        },
      },
      third: {
        message: {
          author: { role: "user" },
          content: { parts: ["And migrations?"] },
          create_time: 1_700_000_003,
        },
      },
    },
  },
]);

const CLAUDE_EXPORT = JSON.stringify([
  {
    name: "Claude chat",
    uuid: "abc",
    created_at: "2024-03-04T10:00:00.000Z",
    chat_messages: [
      { sender: "human", text: "Draft an outline." },
      { sender: "assistant", text: "Here is a possible outline." },
    ],
  },
]);

test("ChatGPT exports become conversations ordered by message time", () => {
  const parsed = parseImportedFile({ name: "conversations.json", text: CHATGPT_EXPORT });
  assert.equal(parsed.format, "chatgpt");
  assert.equal(parsed.error, undefined);
  assert.equal(parsed.sources.length, 1);
  const source = parsed.sources[0];
  assert.equal(source.kind, "conversation");
  assert.equal(source.provider, "ChatGPT");
  assert.equal(source.title, "NTS architecture");
  assert.equal(source.capturedAt, 1_700_000_000_000);
  assert.equal(source.messages.length, 4);
  const body = source.content;
  assert.ok(body.indexOf("Should notes live in SQLite?") < body.indexOf("And migrations?"));
  assert.ok(body.indexOf("And migrations?") < body.indexOf("Yes, with a local index"));
  assert.match(source.origin, /ChatGPT export · conversations\.json/);
});

test("a message range keeps only those turns and records the range", () => {
  const parsed = parseImportedFile({ name: "conversations.json", text: CHATGPT_EXPORT });
  const source = parsed.sources[0];
  const sliced = sliceSource(source, 2, 3);
  assert.equal(sliced.messages.length, 4);
  assert.doesNotMatch(sliced.content, /helpful assistant/);
  assert.match(sliced.content, /Should notes live in SQLite\?/);
  assert.match(sliced.content, /And migrations\?/);
  assert.doesNotMatch(sliced.content, /hash column/);
  assert.match(sliced.origin, /messages 2–3 of 4/);
  assert.equal(sliceSource(source, 1, 4).origin, source.origin);
});

test("Claude exports keep sender roles and the export date", () => {
  const parsed = parseImportedFile({ name: "conversations.json", text: CLAUDE_EXPORT });
  assert.equal(parsed.format, "claude");
  const source = parsed.sources[0];
  assert.equal(source.provider, "Claude");
  assert.equal(source.title, "Claude chat");
  assert.deepEqual(
    source.messages.map((message) => message.role),
    ["user", "assistant"],
  );
  assert.equal(source.capturedAt, Date.parse("2024-03-04T10:00:00.000Z"));
});

test("a plain message list is imported as one conversation", () => {
  const parsed = parseImportedFile({
    name: "thread.json",
    text: JSON.stringify({
      title: "Team thread",
      messages: [
        { role: "user", content: "Ship it?" },
        { role: "assistant", content: "After the tests pass." },
      ],
    }),
  });
  assert.equal(parsed.format, "messages");
  assert.equal(parsed.sources[0].title, "Team thread");
  assert.match(parsed.sources[0].content, /## Assistant\n\nAfter the tests pass\./);
});

test("markdown and txt stay single documents with their file name as title", () => {
  const parsed = parseImportedFile({ name: "release-notes.md", text: "# Release\n\nLocal first." });
  assert.equal(parsed.format, "document");
  assert.equal(parsed.sources[0].kind, "document");
  assert.equal(parsed.sources[0].title, "release-notes");
  assert.equal(parsed.sources[0].fileType, "md");
  assert.equal(parsed.sources[0].messages.length, 0);
});

test("NTS note exports reuse the note title and body", () => {
  const parsed = parseImportedFile({
    name: "note.json",
    text: JSON.stringify({ note: { title: "Offline sync", content: "Queue first, retry later." } }),
  });
  assert.equal(parsed.format, "note");
  assert.equal(parsed.sources[0].title, "Offline sync");
  assert.equal(parsed.sources[0].content, "Queue first, retry later.");
});

test("binary documents are refused with a reason instead of stored as text", () => {
  const parsed = parseImportedFile({ name: "paper.pdf", text: "%PDF-1.7 ..." });
  assert.equal(parsed.format, "unsupported");
  assert.equal(parsed.sources.length, 0);
  assert.match(parsed.unsupported ?? "", /PDF decoding is not implemented/);

  const nul = parseImportedFile({ name: "blob.bin", text: "a\u0000b" });
  assert.equal(nul.format, "unsupported");
  assert.match(nul.unsupported ?? "", /binary data/);
});

test("invalid or unrecognised JSON reports an error and imports nothing", () => {
  const broken = parseImportedFile({ name: "conversations.json", text: "{not json" });
  assert.equal(broken.format, "unsupported");
  assert.match(broken.error ?? "", /not valid JSON/);

  const unknown = parseImportedFile({ name: "data.json", text: JSON.stringify({ rows: [1, 2, 3] }) });
  assert.equal(unknown.format, "unsupported");
  assert.match(unknown.error ?? "", /No conversation/);
});
