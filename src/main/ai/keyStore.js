/** API keys stay encrypted in the main process; the renderer only sees hasKey. */

const { accountSlot, encryptionUsable } = require("../knowledgeStore.js");
const { AiError } = require("./errors.js");
const { PROVIDERS } = require("./settings.js");

const SLOT_PREFIX = "ai-keys:";

function slotFor(accountKey) {
  return SLOT_PREFIX + accountSlot(accountKey);
}

function createAiKeyStore({ safeStorage, store, platform = process.platform }) {
  if (!store) throw new Error("A store is required.");

  function readRecord(accountKey) {
    try {
      const record = store.get(slotFor(accountKey));
      return record && typeof record === "object" ? record : {};
    } catch {
      return {};
    }
  }

  function requireEncryption() {
    if (!encryptionUsable(safeStorage, platform)) {
      throw new AiError(
        "This computer cannot store API keys securely right now. OS encryption is unavailable or insecure.",
        { code: "AI_KEY_STORAGE_UNAVAILABLE", kind: "not_configured" },
      );
    }
  }

  function getKey(accountKey, provider) {
    if (!PROVIDERS.includes(provider) || provider === "ollama") return "";
    const record = readRecord(accountKey);
    const encoded = record.keys?.[provider];
    if (typeof encoded !== "string" || !encoded) return "";
    try {
      requireEncryption();
      return safeStorage.decryptString(Buffer.from(encoded, "base64"));
    } catch (error) {
      console.error(`Could not decrypt the ${provider} API key:`, error instanceof Error ? error.message : error);
      return "";
    }
  }

  function hasKey(accountKey, provider) {
    return !!getKey(accountKey, provider);
  }

  function keyStatus(accountKey) {
    return {
      gemini: hasKey(accountKey, "gemini"),
      openrouter: hasKey(accountKey, "openrouter"),
    };
  }

  function setKey(accountKey, provider, key) {
    if (!PROVIDERS.includes(provider) || provider === "ollama") {
      throw new AiError("That provider does not use an API key in NTS.", {
        code: "AI_INVALID_PROVIDER",
        kind: "invalid_request",
      });
    }
    const value = typeof key === "string" ? key.trim() : "";
    if (value.length < 8 || value.length > 500) {
      throw new AiError("The API key length is not valid.", {
        code: "AI_INVALID_KEY",
        kind: "invalid_request",
      });
    }
    requireEncryption();
    const record = readRecord(accountKey);
    const keys = record.keys && typeof record.keys === "object" ? record.keys : {};
    keys[provider] = safeStorage.encryptString(value).toString("base64");
    store.set(slotFor(accountKey), { version: 1, keys, updatedAt: Date.now() });
    return { ok: true };
  }

  function clearKey(accountKey, provider) {
    if (!PROVIDERS.includes(provider) || provider === "ollama") {
      throw new AiError("That provider does not use an API key in NTS.", {
        code: "AI_INVALID_PROVIDER",
        kind: "invalid_request",
      });
    }
    const record = readRecord(accountKey);
    const keys = record.keys && typeof record.keys === "object" ? { ...record.keys } : {};
    delete keys[provider];
    store.set(slotFor(accountKey), { version: 1, keys, updatedAt: Date.now() });
    return { ok: true };
  }

  return { getKey, hasKey, keyStatus, setKey, clearKey };
}

module.exports = { createAiKeyStore };
