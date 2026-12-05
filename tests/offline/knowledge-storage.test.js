const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createKnowledgeStore } = require("../../src/main/knowledgeStore");

function memoryStore(initial = new Map()) {
  return {
    values: initial,
    get(key) {
      return initial.get(key);
    },
    set(key, value) {
      initial.set(key, value);
    },
    delete(key) {
      initial.delete(key);
    },
  };
}

function fakeSafeStorage(available) {
  const xor = (buffer) => Buffer.from(buffer.map((byte) => byte ^ 0x5a));
  return {
    isEncryptionAvailable: () => available,
    encryptString: (value) => xor(Buffer.from(value, "utf8")),
    decryptString: (value) => xor(value).toString("utf8"),
  };
}

test("encryption unavailable refuses to write anything, including plaintext", () => {
  const store = memoryStore();
  const storage = createKnowledgeStore({ store, safeStorage: fakeSafeStorage(false) });
  const result = storage.saveKnowledgeStore("User@Example.com", '{"notes":["private"]}');
  assert.equal(result.ok, false);
  assert.match(result.error, /not written/);
  assert.equal(store.values.size, 0);
});

test("a missing safeStorage provider refuses to write without crashing", () => {
  const store = memoryStore();
  const storage = createKnowledgeStore({ store, safeStorage: undefined });
  const result = storage.saveKnowledgeStore("local", "{}");
  assert.equal(result.ok, false);
  assert.equal(store.values.size, 0);
  assert.deepEqual(storage.loadKnowledgeStore("local"), { ok: true, found: false });
});

test("the basic_text backend is rejected as insecure", () => {
  const store = memoryStore();
  const safeStorage = {
    ...fakeSafeStorage(true),
    getSelectedStorageBackend: () => "basic_text",
  };
  const storage = createKnowledgeStore({ store, safeStorage, platform: "linux" });
  const result = storage.saveKnowledgeStore("local", "{}");
  assert.equal(result.ok, false);
  assert.match(result.error, /insecure/);
  assert.equal(store.values.size, 0);
});

test("encrypted storage round-trips without storing the plaintext payload", () => {
  const store = memoryStore();
  const storage = createKnowledgeStore({ store, safeStorage: fakeSafeStorage(true) });
  const payload = '{"notes":["private"]}';
  const result = storage.saveKnowledgeStore("User@Example.com", payload);
  assert.equal(result.ok, true);
  const [record] = [...store.values.values()];
  assert.equal(record.encrypted, true);
  assert.doesNotMatch(Buffer.from(record.data, "base64").toString("utf8"), /private/);
  const loaded = storage.loadKnowledgeStore("user@example.com");
  assert.deepEqual(loaded, {
    ok: true,
    found: true,
    data: payload,
    bytes: result.bytes,
    encrypted: true,
  });
});

test("a malformed encrypted store is never overwritten", () => {
  const store = memoryStore();
  const storage = createKnowledgeStore({ store, safeStorage: fakeSafeStorage(true) });
  const saved = storage.saveKnowledgeStore("local", "{}");
  assert.equal(saved.ok, true);
  const [key] = [...store.values.keys()];
  store.values.set(key, { version: 1, encrypted: true, data: null });
  const result = storage.saveKnowledgeStore("local", '{"notes":["new"]}');
  assert.equal(result.ok, false);
  assert.match(result.error, /left untouched/);
  assert.equal(store.values.get(key).data, null);
});
