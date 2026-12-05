/** Non-secret provider settings. Keys never pass through this module. */

const PROVIDERS = Object.freeze(["gemini", "openrouter", "ollama"]);

const DEFAULT_MODELS = Object.freeze({
  gemini: "gemini-3.8-flash",
  openrouter: [
    "baidu/ernie-5.5-flash-preview:free",
    "google/gemma-4-26b-a4b-it:free",
    "liquid/lfm-3-1.7b:free",
    "google/gemma-4-31b-it:free",
    "openrouter/free",
  ],
  ollama: "llama3.2",
});

const DEFAULT_EMBEDDING_MODEL = "gemini-embedding-001";
const DEFAULT_EMBEDDING_DIMENSIONS = 768;

const DEFAULT_MANUAL_MODELS = Object.freeze([
  { provider: "gemini", model: DEFAULT_MODELS.gemini },
  { provider: "openrouter", model: DEFAULT_MODELS.openrouter[0] },
]);

function text(value, fallback, maxLength) {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  return trimmed.slice(0, maxLength);
}

function isFreeModel(id) {
  return typeof id === "string" && (id.endsWith(":free") || id === "openrouter/free");
}

function normalizeModels(value) {
  const source = Array.isArray(value) ? value : [];
  const models = source
    .filter(isFreeModel)
    .map((model) => model.trim().slice(0, 200))
    .filter(Boolean);
  return models.length ? [...new Set(models)].slice(0, 10) : [...DEFAULT_MODELS.openrouter];
}

function normalizeManualModels(value, fallbackProvider, settings) {
  const entries = [];
  for (const item of Array.isArray(value) ? value.slice(0, 32) : []) {
    if (!item || typeof item !== "object") continue;
    const provider = PROVIDERS.includes(item.provider) ? item.provider : null;
    const model = typeof item.model === "string" ? item.model.trim().slice(0, 200) : "";
    if (!provider || !model) continue;
    if (provider === "openrouter" && !isFreeModel(model)) continue;
    if (entries.some((entry) => entry.provider === provider && entry.model === model)) continue;
    entries.push({ provider, model });
  }
  if (entries.length) return entries.slice(0, 16);

  const provider = PROVIDERS.includes(fallbackProvider) ? fallbackProvider : "gemini";
  const model =
    provider === "gemini"
      ? settings.gemini.model
      : provider === "openrouter"
        ? settings.openrouter.models[0]
        : settings.ollama.model;
  return model ? [{ provider, model }] : [];
}

function clampNumber(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, Math.round(number)));
}

function normalizeEmbeddings(value) {
  const source = value && typeof value === "object" ? value : {};
  return {
    enabled: source.enabled === true,
    model: text(source.model, DEFAULT_EMBEDDING_MODEL, 120),
    dimensions: clampNumber(source.dimensions, 128, 3072, DEFAULT_EMBEDDING_DIMENSIONS),
  };
}

function normalizeAiSettings(input) {
  const source = input && typeof input === "object" ? input : {};
  const gemini = source.gemini && typeof source.gemini === "object" ? source.gemini : {};
  const openrouter = source.openrouter && typeof source.openrouter === "object" ? source.openrouter : {};
  const ollama = source.ollama && typeof source.ollama === "object" ? source.ollama : {};

  const manualProvider = PROVIDERS.includes(source.manualProvider) ? source.manualProvider : "gemini";
  const manualModels = normalizeManualModels(source.manualModels, manualProvider, {
    gemini: { model: text(gemini.model, DEFAULT_MODELS.gemini, 120) },
    openrouter: { models: normalizeModels(openrouter.models) },
    ollama: { model: text(ollama.model, DEFAULT_MODELS.ollama, 160) },
  });

  return {
    mode: source.mode === "manual" ? "manual" : "auto",
    manualProvider,
    manualModels,
    fallback: source.fallback !== false,
    allowCloud: source.allowCloud === true,
    dailyRequestLimit: clampNumber(source.dailyRequestLimit, 0, 1000, 30),
    gemini: {
      enabled: gemini.enabled !== false,
      model: text(gemini.model, DEFAULT_MODELS.gemini, 120),
    },
    openrouter: {
      enabled: openrouter.enabled !== false,
      models: normalizeModels(openrouter.models),
    },
    ollama: {
      enabled: ollama.enabled === true,
      url: text(ollama.url, "http://127.0.0.1:11434", 500),
      model: text(ollama.model, DEFAULT_MODELS.ollama, 160),
    },
    embeddings: normalizeEmbeddings(source.embeddings),
  };
}

function normalizeMessages(value) {
  const source = Array.isArray(value) ? value : [];
  const messages = [];
  for (const item of source.slice(0, 30)) {
    if (!item || typeof item !== "object") continue;
    const role = ["system", "user", "assistant"].includes(item.role) ? item.role : "user";
    const content = typeof item.content === "string" ? item.content.trim() : "";
    if (!content) continue;
    messages.push({ role, content: content.slice(0, 24_000) });
  }
  return messages;
}

module.exports = {
  DEFAULT_EMBEDDING_MODEL,
  DEFAULT_EMBEDDING_DIMENSIONS,
  PROVIDERS,
  DEFAULT_MODELS,
  DEFAULT_MANUAL_MODELS,
  normalizeAiSettings,
  normalizeMessages,
  isFreeModel,
};
