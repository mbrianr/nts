const { safeStorage } = require("electron");
const Store = require("electron-store");
const { createKnowledgeStore, MAX_KNOWLEDGE_BYTES } = require("./knowledgeStore");

const store = new Store({ name: "nts-knowledge" });
const storage = createKnowledgeStore({ safeStorage, store });

module.exports = {
  ...storage,
  MAX_KNOWLEDGE_BYTES,
};
