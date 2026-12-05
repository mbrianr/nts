const Store = require("electron-store");
const { safeStorage } = require("electron");
const { createAiKeyStore } = require("./keyStore.js");
const { createUsageLog } = require("./usageLog.js");
const { createProviderManager } = require("./providerManager.js");
const { createEmbeddingManager } = require("./embeddingManager.js");
const { createEmbeddingCache } = require("./embeddingCache.js");
const gemini = require("./providers/gemini.js");
const openrouter = require("./providers/openrouter.js");
const ollama = require("./providers/ollama.js");

const aiKeyStore = createAiKeyStore({
  safeStorage,
  store: new Store({ name: "nts-ai" }),
});
const aiUsageLog = createUsageLog({
  store: new Store({ name: "nts-ai-usage" }),
});
const aiProviders = { gemini, openrouter, ollama };
const aiManager = createProviderManager({
  providers: aiProviders,
  keyStore: aiKeyStore,
  usageLog: aiUsageLog,
});
const aiEmbeddingCache = createEmbeddingCache({
  store: new Store({ name: "nts-ai-embeddings" }),
});
const aiEmbeddingManager = createEmbeddingManager({
  providers: aiProviders,
  keyStore: aiKeyStore,
  cache: aiEmbeddingCache,
});

module.exports = {
  aiKeyStore,
  aiUsageLog,
  aiManager,
  aiProviders,
  aiEmbeddingCache,
  aiEmbeddingManager,
};
