const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createEmbeddingManager } = require("../../src/main/ai/embeddingManager.js");
const { encodeVector, decodeVector } = require("../../src/main/ai/embeddingCache.js");

const DIMENSIONS = 128;

function settings(overrides = {}) {
  return {
    mode: "auto",
    manualProvider: "gemini",
    manualModels: [{ provider: "gemini", model: "gemini-3.8-flash" }],
    fallback: true,
    allowCloud: true,
    dailyRequestLimit: 30,
    gemini: { enabled: true, model: "gemini-3.8-flash" },
    openrouter: { enabled: false, models: ["openrouter/free"] },
    ollama: { enabled: false, url: "http://127.0.0.1:11434", model: "llama3.2" },
    embeddings: { enabled: true, model: "gemini-embedding-001", dimensions: DIMENSIONS },
    ...overrides,
  };
}

function memoryCache() {
  const entries = new Map();
  return {
    entries,
    get: (model, dimensions, hash) => entries.get(`${model}|${dimensions}|${hash}`) ?? null,
    set: (model, dimensions, hash, value) => entries.set(`${model}|${dimensions}|${hash}`, value),
    size: () => entries.size,
    encodeVector,
    decodeVector,
    clear: () => entries.clear(),
  };
}

function fakeProvider() {
  const calls = [];
  return {
    calls,
    async embed({ texts, tasks, model, dimensions }) {
      calls.push({ count: texts.length, tasks: [...tasks], model, dimensions });
      return {
        model,
        dimensions,
        vectors: texts.map((_text, index) => {
          const vector = new Float32Array(dimensions);
          vector[index % dimensions] = 1;
          return vector;
        }),
      };
    },
  };
}

function managerWith(overrides = {}) {
  const provider = fakeProvider();
  const cache = memoryCache();
  const keys = { gemini: "test-key", openrouter: "" };
  const manager = createEmbeddingManager({
    providers: { gemini: provider, openrouter: {}, ollama: {} },
    keyStore: { getKey: (_account, name) => keys[name] ?? "" },
    cache,
  });
  return { manager, provider, cache, keys, ...overrides };
}

test("embeds in batches of 50 and preserves document/query task types", async () => {
  const { manager, provider } = managerWith();
  const items = Array.from({ length: 60 }, (_value, index) => ({
    hash: `hash-${index}`,
    text: `note ${index}`,
    task: index === 59 ? "query" : "document",
  }));

  const result = await manager.embed({ accountKey: "acct", items, settings: settings() });

  assert.equal(provider.calls.length, 2);
  assert.deepEqual(provider.calls.map((call) => call.count), [50, 10]);
  assert.equal(provider.calls[0].model, "gemini-embedding-001");
  assert.equal(provider.calls[0].dimensions, DIMENSIONS);
  assert.equal(provider.calls[0].tasks[0], "RETRIEVAL_DOCUMENT");
  assert.equal(provider.calls[1].tasks.at(-1), "RETRIEVAL_QUERY");
  assert.equal(result.modelId, `gemini-embedding-001@${DIMENSIONS}`);
  assert.equal(Object.keys(result.vectors).length, 60);
  assert.equal(result.requested, 60);
  assert.equal(result.cached, 0);
});

test("the hash cache answers repeats without another provider call", async () => {
  const { manager, provider } = managerWith();
  const items = [
    { hash: "a", text: "first note" },
    { hash: "b", text: "second note" },
  ];
  const first = await manager.embed({ accountKey: "acct", items, settings: settings() });
  assert.equal(provider.calls.length, 1);
  assert.equal(first.requested, 2);

  const second = await manager.embed({ accountKey: "acct", items, settings: settings() });
  assert.equal(provider.calls.length, 1);
  assert.equal(second.requested, 0);
  assert.equal(second.cached, 2);
  assert.equal(second.vectors.a, first.vectors.a);
});

test("deduplicates identical hashes inside one request", async () => {
  const { manager, provider } = managerWith();
  const items = [
    { hash: "same", text: "identical text" },
    { hash: "same", text: "identical text" },
  ];
  const result = await manager.embed({ accountKey: "acct", items, settings: settings() });
  assert.equal(provider.calls.length, 1);
  assert.equal(provider.calls[0].count, 1);
  assert.equal(result.requested, 1);
});

test("refuses to send text unless the toggle, consent and key are all present", async () => {
  const disabled = managerWith();
  await assert.rejects(
    () =>
      disabled.manager.embed({
        accountKey: "acct",
        items: [{ hash: "a", text: "note" }],
        settings: settings({ embeddings: { enabled: false, model: "gemini-embedding-001", dimensions: DIMENSIONS } }),
      }),
    (error) => error.code === "AI_EMBEDDINGS_DISABLED",
  );

  const noConsent = managerWith();
  await assert.rejects(
    () =>
      noConsent.manager.embed({
        accountKey: "acct",
        items: [{ hash: "a", text: "note" }],
        settings: settings({ allowCloud: false }),
      }),
    (error) => error.code === "AI_CLOUD_DISABLED",
  );

  const noKey = managerWith();
  noKey.keys.gemini = "";
  await assert.rejects(
    () =>
      noKey.manager.embed({
        accountKey: "acct",
        items: [{ hash: "a", text: "note" }],
        settings: settings(),
      }),
    (error) => error.code === "GEMINI_KEY_MISSING",
  );

  assert.equal(disabled.provider.calls.length, 0);
  assert.equal(noConsent.provider.calls.length, 0);
  assert.equal(noKey.provider.calls.length, 0);
});

test("int8 cache round-trip keeps cosine similarity above 0.999", () => {
  const vector = new Float32Array(DIMENSIONS);
  for (let index = 0; index < DIMENSIONS; index += 1) vector[index] = Math.sin(index / 7);
  let length = 0;
  for (const value of vector) length += value * value;
  length = Math.sqrt(length);
  for (let index = 0; index < DIMENSIONS; index += 1) vector[index] /= length;

  const restored = decodeVector(encodeVector(vector));
  assert.equal(restored.length, DIMENSIONS);
  let dot = 0;
  for (let index = 0; index < DIMENSIONS; index += 1) dot += vector[index] * restored[index];
  assert.ok(dot > 0.999, `cosine was ${dot}`);
});
