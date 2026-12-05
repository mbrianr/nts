/** Gemini adapter for the official Interactions API. */

const { AiError } = require("../errors.js");
const { requestJson, withRetries } = require("../http.js");

const BASE_URL = "https://generativelanguage.googleapis.com/v1beta";
const PROVIDER = "gemini";

function modelName(model) {
  return typeof model === "string" ? model.trim() : "";
}

function promptFrom(messages) {
  return messages
    .map((message) => `${message.role.toUpperCase()}: ${message.content}`)
    .join("\n\n");
}

function extractText(data) {
  const steps = Array.isArray(data?.steps) ? data.steps : [];
  const parts = [];
  for (const step of steps) {
    if (step?.type !== "model_output") continue;
    for (const item of step.content ?? []) {
      if (item?.type === "text" && typeof item.text === "string") parts.push(item.text);
    }
  }
  if (!parts.length && typeof data?.output_text === "string") parts.push(data.output_text);
  if (!parts.length) {
    for (const candidate of data?.candidates ?? []) {
      for (const part of candidate?.content?.parts ?? []) {
        if (typeof part?.text === "string") parts.push(part.text);
      }
    }
  }
  return parts.join("\n").trim();
}

function usageOf(data) {
  const usage = data?.usage;
  if (!usage || typeof usage !== "object") return undefined;
  return {
    inputTokens: Number(usage.total_input_tokens ?? usage.input_tokens ?? usage.prompt_tokens) || undefined,
    outputTokens: Number(usage.total_output_tokens ?? usage.output_tokens ?? usage.completion_tokens) || undefined,
  };
}

async function chat({ messages, settings, key, signal, model: modelOverride }) {
  const model = modelName(modelOverride) || modelName(settings?.gemini?.model);
  if (!key) {
    throw new AiError("Add a Gemini API key first.", {
      code: "GEMINI_KEY_MISSING",
      kind: "not_configured",
      provider: PROVIDER,
      model,
    });
  }
  if (!model) {
    throw new AiError("Choose a Gemini model first.", {
      code: "GEMINI_MODEL_MISSING",
      kind: "not_configured",
      provider: PROVIDER,
    });
  }

  const system = messages.filter((message) => message.role === "system").map((message) => message.content).join("\n\n");
  const body = {
    model,
    input: promptFrom(messages.filter((message) => message.role !== "system")),
    store: false,
    generation_config: { max_output_tokens: 1200 },
  };
  if (system) body.system_instruction = system;

  const { data } = await withRetries(
    () =>
      requestJson(`${BASE_URL}/interactions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": key,
        },
        body: JSON.stringify(body),
        signal,
        provider: "Gemini",
        model,
        timeoutMs: 60_000,
      }),
    { retries: 1, signal, provider: PROVIDER, model },
  );

  const text = extractText(data);
  if (!text) {
    throw new AiError("Gemini returned an empty answer.", {
      code: "GEMINI_EMPTY",
      kind: "unavailable",
      provider: PROVIDER,
      model,
    });
  }
  return { text, model, usage: usageOf(data) };
}

/** Batch text embeddings; callers cache by content hash, so this stays opt-in. */
async function embed({ texts, tasks, model, dimensions, key, signal }) {
  if (!key) {
    throw new AiError("Add a Gemini API key first.", {
      code: "GEMINI_KEY_MISSING",
      kind: "not_configured",
      provider: PROVIDER,
    });
  }
  const name = modelName(model);
  if (!name) {
    throw new AiError("Choose a Gemini embedding model first.", {
      code: "GEMINI_MODEL_MISSING",
      kind: "not_configured",
      provider: PROVIDER,
    });
  }
  const input = Array.isArray(texts)
    ? texts.filter((value) => typeof value === "string" && value.trim())
    : [];
  if (!input.length) return { model: name, dimensions, vectors: [] };

  const size = Math.max(128, Math.min(3072, Math.round(Number(dimensions) || 768)));
  const { data } = await withRetries(
    () =>
      requestJson(`${BASE_URL}/models/${encodeURIComponent(name)}:batchEmbedContents`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": key,
        },
        body: JSON.stringify({
          requests: input.map((value, index) => ({
            model: `models/${name}`,
            content: { parts: [{ text: value }] },
            taskType: tasks?.[index] === "RETRIEVAL_QUERY" ? "RETRIEVAL_QUERY" : "RETRIEVAL_DOCUMENT",
            outputDimensionality: size,
          })),
        }),
        signal,
        provider: "Gemini",
        model: name,
        timeoutMs: 60_000,
      }),
    { retries: 1, signal, provider: PROVIDER, model: name },
  );

  const vectors = [];
  for (const embedding of data?.embeddings ?? []) {
    const values = Array.isArray(embedding?.values) ? embedding.values.map(Number) : [];
    if (values.length !== size || values.some((value) => !Number.isFinite(value))) {
      vectors.push(undefined);
      continue;
    }
    let sum = 0;
    for (const value of values) sum += value * value;
    const length = Math.sqrt(sum) || 1;
    vectors.push(Float32Array.from(values, (value) => value / length));
  }
  if (vectors.length !== input.length || vectors.some((vector) => !vector)) {
    throw new AiError("Gemini returned incomplete embeddings.", {
      code: "GEMINI_EMBEDDING_INVALID",
      kind: "unavailable",
      provider: PROVIDER,
      model: name,
    });
  }
  return { model: name, dimensions: size, vectors };
}

async function listModels({ key, signal }) {
  if (!key) {
    throw new AiError("Add a Gemini API key first.", {
      code: "GEMINI_KEY_MISSING",
      kind: "not_configured",
      provider: PROVIDER,
    });
  }
  const { data } = await requestJson(`${BASE_URL}/models?pageSize=1000`, {
    headers: { "x-goog-api-key": key },
    signal,
    provider: "Gemini",
    timeoutMs: 30_000,
  });
  const models = [];
  for (const model of data?.models ?? []) {
    const name = typeof model?.name === "string" ? model.name.replace(/^models\//, "") : "";
    if (!name) continue;
    if (!/gemini|gemma/i.test(name)) continue;
    const methods = Array.isArray(model?.supportedGenerationMethods) ? model.supportedGenerationMethods : [];
    if (methods.length && !methods.includes("generateContent") && !methods.includes("interactions")) continue;
    models.push(name);
  }
  return [...new Set(models)].sort();
}

async function test({ settings, key, signal }) {
  const started = Date.now();
  const models = await listModels({ key, signal });
  const model = modelName(settings?.gemini?.model);
  return {
    ok: true,
    latencyMs: Date.now() - started,
    model,
    models,
    configured: models.includes(model),
  };
}

module.exports = { id: PROVIDER, chat, embed, listModels, test, extractText };
