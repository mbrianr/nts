import { test } from "node:test";
import assert from "node:assert/strict";
import {
  compactStore,
  decodeBrainStore,
  emptyStore,
  encodeBrainStore,
  estimateStoreBytes,
  hasBrainStoreData,
  loadBrainStore,
  mergeSuggestions,
  saveBrainStore,
  storageKey,
  withActivity,
} from "../../src/renderer/second-brain/store";
import type { ActivityEvent, NoteVersion, Suggestion } from "../../src/renderer/second-brain/types";

const memory = new Map<string, string>();
let failWrites = false;

const fakeStorage = {
  getItem: (key: string) => memory.get(key) ?? null,
  setItem: (key: string, value: string) => {
    if (failWrites) throw new Error("quota exceeded");
    memory.set(key, value);
  },
  removeItem: (key: string) => {
    memory.delete(key);
  },
  clear: () => memory.clear(),
  key: (index: number) => [...memory.keys()][index] ?? null,
  get length() {
    return memory.size;
  },
};

(globalThis as unknown as { localStorage: typeof fakeStorage }).localStorage = fakeStorage;

function suggestion(overrides: Partial<Suggestion> = {}): Suggestion {
  return {
    id: "s1",
    kind: "link",
    agent: "connector",
    docId: "note:1",
    title: "Link A to B",
    detail: "They share a concept.",
    evidence: [],
    confidence: 0.5,
    status: "open",
    createdAt: 1,
    ...overrides,
  };
}

test("store round-trips through the account-scoped key", () => {
  memory.clear();
  failWrites = false;
  const store = emptyStore();
  store.sources.push({
    id: "source-1",
    kind: "conversation",
    title: "Imported",
    origin: "test",
    content: "content",
    capturedAt: 1,
    hash: "hash",
    redactions: 0,
  });
  const saved = saveBrainStore("User@Example.com", store);
  assert.equal(saved.ok, true);
  assert.ok(memory.has(storageKey("user@example.com")));
  const loaded = loadBrainStore("user@example.com");
  assert.equal(loaded.recovered, false);
  assert.equal(loaded.store.sources.length, 1);
  assert.equal(loaded.store.settings.redactSecrets, true);
});

test("automation policy starts off and round-trips", () => {
  memory.clear();
  failWrites = false;
  const store = emptyStore();
  assert.equal(store.settings.automation.autoTriage, false);
  assert.equal(store.settings.automation.autoResearch, false);
  assert.equal(store.settings.automation.autoIdeas, false);
  store.settings.automation.autoTriage = true;
  store.settings.automation.autoIdeas = true;
  store.settings.automation.lastResearchAt = 123;
  store.settings.automation.lastIdeasAt = 456;
  store.settings.automation.lastIdeasDocId = "note:42";
  const saved = saveBrainStore("policy@example.com", store);
  assert.equal(saved.ok, true);
  const loaded = loadBrainStore("policy@example.com");
  assert.equal(loaded.store.settings.automation.autoTriage, true);
  assert.equal(loaded.store.settings.automation.autoResearch, false);
  assert.equal(loaded.store.settings.automation.autoIdeas, true);
  assert.equal(loaded.store.settings.automation.lastResearchAt, 123);
  assert.equal(loaded.store.settings.automation.lastIdeasAt, 456);
  assert.equal(loaded.store.settings.automation.lastIdeasDocId, "note:42");
});

test("corrupt storage recovers to an empty workspace", () => {
  memory.clear();
  failWrites = false;
  memory.set(storageKey("local"), "{not json");
  const loaded = loadBrainStore("local");
  assert.equal(loaded.recovered, true);
  assert.match(loaded.error ?? "", /parsed/i);
  assert.equal(loaded.store.sources.length, 0);
});

test("write failures are reported instead of throwing", () => {
  memory.clear();
  failWrites = true;
  const saved = saveBrainStore("local", emptyStore());
  failWrites = false;
  assert.equal(saved.ok, false);
  assert.match(saved.error ?? "", /full/i);
  assert.ok(saved.bytes > 0);
});

test("compactStore caps activity, suggestions, versions, chat and runs", () => {
  const store = emptyStore();
  store.activity = Array.from({ length: 450 }, (_, index) => ({
    id: `a${index}`,
    at: index,
    kind: "index",
    message: "event",
  })) satisfies ActivityEvent[];
  store.suggestions = Array.from({ length: 550 }, (_, index) => suggestion({ id: `s${index}` }));
  store.versions = Array.from({ length: 100 }, (_, index) => ({
    id: `v${index}`,
    noteId: 1,
    noteTitle: "Note",
    content: "content",
    at: index,
    reason: "test",
  })) satisfies NoteVersion[];
  store.chat = Array.from({ length: 220 }, (_, index) => ({
    id: `c${index}`,
    role: "user" as const,
    text: "hi",
    at: index,
  }));
  store.runs = Array.from({ length: 70 }, (_, index) => ({
    id: `r${index}`,
    agent: "reviewer" as const,
    startedAt: index,
    finishedAt: index,
    status: "ok" as const,
    summary: "ok",
    produced: 0,
  }));

  const compact = compactStore(store);
  assert.equal(compact.activity.length, 400);
  assert.equal(compact.suggestions.length, 500);
  assert.equal(compact.versions.length, 80);
  assert.equal(compact.chat.length, 200);
  assert.equal(compact.runs.length, 60);
});

test("withActivity prepends an event and estimateStoreBytes is positive", () => {
  const store = withActivity(emptyStore(), "research", "Prepared a diff", "not applied");
  assert.equal(store.activity[0].message, "Prepared a diff");
  assert.ok(estimateStoreBytes(store) > 0);
});

test("encodeBrainStore and decodeBrainStore round-trip a populated store", () => {
  const store = emptyStore();
  store.sources.push({
    id: "source-1",
    kind: "conversation",
    title: "Round-trip source",
    origin: "test",
    content: "content",
    capturedAt: 1,
    hash: "hash",
    redactions: 0,
  });
  store.settings.excludeNoteIds = [3];

  const decoded = decodeBrainStore(encodeBrainStore(store));
  assert.equal(decoded.recovered, false);
  assert.equal(decoded.store.sources[0]?.title, "Round-trip source");
  assert.deepEqual(decoded.store.settings.excludeNoteIds, [3]);
  assert.equal(hasBrainStoreData(decoded.store), true);
  assert.equal(hasBrainStoreData(emptyStore()), false);
});

test("decodeBrainStore preserves corrupt data as a recoverable empty store", () => {
  const decoded = decodeBrainStore("{not json");
  assert.equal(decoded.recovered, true);
  assert.equal(decoded.store.sources.length, 0);
  assert.match(decoded.error ?? "", /parsed/i);
});

test("mergeSuggestions preserves decisions and only adds new fingerprints", () => {
  const existing = suggestion({ status: "dismissed" });
  const same = suggestion({ id: "s2" });
  const fresh = suggestion({ id: "s3", title: "Link C to D" });
  const result = mergeSuggestions([existing], [same, fresh]);
  assert.equal(result.added, 1);
  assert.equal(result.merged.length, 2);
  assert.equal(result.merged.find((item) => item.id === "s1")?.status, "dismissed");
  assert.ok(result.merged.some((item) => item.id === "s3"));
});
