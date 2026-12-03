const { ipcMain } = require("electron");
const {
  loadKnowledgeStore,
  saveKnowledgeStore,
  clearKnowledgeStore,
} = require("../knowledgeStorage.js");

function validAccountKey(value) {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 320;
}

function registerKnowledgeHandlers() {
  ipcMain.handle("knowledge-load", (_event, accountKey) => {
    if (!validAccountKey(accountKey)) {
      return { ok: false, found: false, error: "A valid account is required to load the knowledge store." };
    }
    return loadKnowledgeStore(accountKey);
  });

  ipcMain.handle("knowledge-save", (_event, payload) => {
    if (!payload || !validAccountKey(payload.accountKey) || typeof payload.data !== "string") {
      return { ok: false, bytes: 0, error: "A valid account and JSON payload are required." };
    }
    return saveKnowledgeStore(payload.accountKey, payload.data);
  });

  ipcMain.handle("knowledge-clear", (_event, accountKey) => {
    if (!validAccountKey(accountKey)) {
      return { ok: false, error: "A valid account is required to clear the knowledge store." };
    }
    return clearKnowledgeStore(accountKey);
  });
}

module.exports = { registerKnowledgeHandlers };
