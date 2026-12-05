const crypto = require("crypto");

const SLOT_PREFIX = "account:";
const MAX_BYTES = 25_000_000;

function accountSlot(accountKey) {
  const normalized = String(accountKey || "").trim().toLowerCase() || "local";
  return SLOT_PREFIX + crypto.createHash("sha256").update(normalized).digest("hex");
}

function encryptionUsable(safeStorage, platform) {
  if (typeof safeStorage?.isEncryptionAvailable !== "function") return false;
  try {
    if (!safeStorage.isEncryptionAvailable()) return false;
    // This backend only obfuscates data with a hard-coded key. It is not safe
    // to call it encryption, so refuse it on Linux and keep the store untouched.
    if (platform === "linux" && typeof safeStorage.getSelectedStorageBackend === "function") {
      if (safeStorage.getSelectedStorageBackend() === "basic_text") return false;
    }
    return true;
  } catch {
    return false;
  }
}

function createKnowledgeStore({ safeStorage, store, platform = process.platform }) {
  if (!store) throw new Error("A store is required.");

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
      if (!encryptionUsable(safeStorage, platform)) {
        return {
          ok: false,
          found: true,
          error: "This computer cannot decrypt the knowledge store securely right now.",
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

    const slot = accountSlot(accountKey);
    try {
      const existing = store.get(slot);
      if (existing && (typeof existing.data !== "string" || !existing.data)) {
        return {
          ok: false,
          bytes,
          error: "The existing encrypted knowledge store is malformed and was left untouched.",
        };
      }
      if (!encryptionUsable(safeStorage, platform)) {
        return {
          ok: false,
          bytes,
          error: "OS encryption is unavailable or insecure, so the knowledge store was not written.",
        };
      }
      const encrypted = safeStorage.encryptString(data).toString("base64");
      store.set(slot, {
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

  return { loadKnowledgeStore, saveKnowledgeStore, clearKnowledgeStore };
}

module.exports = {
  accountSlot,
  createKnowledgeStore,
  encryptionUsable,
  MAX_KNOWLEDGE_BYTES: MAX_BYTES,
};
