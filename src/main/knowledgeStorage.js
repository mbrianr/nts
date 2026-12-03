const crypto = require("crypto");
const { safeStorage } = require("electron");
const Store = require("electron-store");

const store = new Store({ name: "nts-knowledge" });
const SLOT_PREFIX = "account:";
const MAX_BYTES = 25_000_000;

function accountSlot(accountKey) {
  const normalized = String(accountKey || "").trim().toLowerCase() || "local";
  return SLOT_PREFIX + crypto.createHash("sha256").update(normalized).digest("hex");
}

function loadKnowledgeStore(accountKey) {
  const slot = accountSlot(accountKey);
  let record;
  try {
    record = store.get(slot);
  } catch (error) {
    console.error("Could not read the knowledge store:", error);
    return { ok: false, found: false, error: "The encrypted knowledge store could not be read." };
  }
  if (!record) return { ok: true, found: false };
  if (typeof record.data !== "string" || !record.data) {
    return { ok: false, found: true, error: "The encrypted knowledge store is malformed." };
  }

  try {
    if (!safeStorage.isEncryptionAvailable()) {
      return {
        ok: false,
        found: true,
        error: "This computer cannot decrypt the knowledge store right now.",
      };
    }
    const data = safeStorage.decryptString(Buffer.from(record.data, "base64"));
    return { ok: true, found: true, data, bytes: record.bytes || Buffer.byteLength(data), encrypted: true };
  } catch (error) {
    console.error("Could not decrypt the knowledge store:", error);
    return { ok: false, found: true, error: "The encrypted knowledge store could not be decrypted." };
  }
}

function saveKnowledgeStore(accountKey, data) {
  if (typeof data !== "string") {
    return { ok: false, bytes: 0, error: "The knowledge store payload must be JSON text." };
  }
  const bytes = Buffer.byteLength(data, "utf8");
  if (bytes > MAX_BYTES) {
    return {
      ok: false,
      bytes,
      error: `The knowledge store is too large (${Math.round(bytes / 1_000_000)} MB; limit ${MAX_BYTES / 1_000_000} MB). Remove sources or snapshots.`,
    };
  }

  try {
    if (!safeStorage.isEncryptionAvailable()) {
      return {
        ok: false,
        bytes,
        error: "OS encryption is unavailable, so the knowledge store was not written.",
      };
    }
    const encrypted = safeStorage.encryptString(data).toString("base64");
    store.set(accountSlot(accountKey), {
      version: 1,
      encrypted: true,
      data: encrypted,
      bytes,
      updatedAt: Date.now(),
    });
    return { ok: true, bytes };
  } catch (error) {
    console.error("Could not encrypt and save the knowledge store:", error);
    return { ok: false, bytes, error: "The encrypted knowledge store could not be saved." };
  }
}

function clearKnowledgeStore(accountKey) {
  try {
    store.delete(accountSlot(accountKey));
    return { ok: true };
  } catch (error) {
    console.error("Could not clear the knowledge store:", error);
    return { ok: false, error: "The knowledge store could not be cleared." };
  }
}

module.exports = {
  loadKnowledgeStore,
  saveKnowledgeStore,
  clearKnowledgeStore,
  MAX_KNOWLEDGE_BYTES: MAX_BYTES,
};
