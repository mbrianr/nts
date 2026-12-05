/** OpenRouter adapter. Only IDs ending in :free (or openrouter/free) are allowed. */

const { AiError } = require("../errors.js");
const { requestJson, withRetries } = require("../http.js");
const { normalizeAiSettings, isFreeModel } = require("../settings.js");

const ENDPOINT = "https://openrouter.ai/api/v1/chat/completions";
const MODELS_ENDPOINT = "https://openrouter.ai/api/v1/models";
const PROVIDER = "openrouter";

function headers(key) {
  return {
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
    "HTTP-Referer": "https://github.com/lyfthora/nts",
    "X-OpenRouter-Title": "NTS",
  };
}

function freeModels(settings) {
  const normalized = normalizeAiSettings(settings);
  return normalized.openrouter.models.filter(isFreeModel).slice(0, 6);
}

function modelsFor(settings, override) {
  if (override === undefined || override === null || override === "") return freeModels(settings);
  const model = typeof override === "string" ? override.trim() : "";
  if (!isFreeModel(model)) {
    throw new AiError("Only free OpenRouter models are allowed.", {
      code: "OPENROUTER_PAID_BLOCKED",
      kind: "not_configured",
      provider: PROVIDER,
      model,
    });
  }
  return [model];
}

async function chat({ messages, settings, key, signal, model: modelOverride }) {
  if (!key) {
    throw new AiError("Add an OpenRouter API key first.", {
      code: "OPENROUTER_KEY_MISSING",
      kind: "not_configured",
      provider: PROVIDER,
    });
  }
  const models = modelsFor(settings, modelOverride);
  if (!models.length) {
    throw new AiError("Configure at least one free OpenRouter model.", {
      code: "OPENROUTER_NO_FREE_MODEL",
      kind: "not_configured",
      provider: PROVIDER,
    });
  }

  let last;
  for (const model of models) {
    try {
      const { data } = await withRetries(
        () =>
          requestJson(ENDPOINT, {
            method: "POST",
            headers: headers(key),
            body: JSON.stringify({ model, messages, stream: false }),
            signal,
            provider: "OpenRouter",
            model,
            timeoutMs: 60_000,
          }),
        { retries: 1, signal, provider: PROVIDER, model },
      );
      const text = data?.choices?.[0]?.message?.content;
      if (typeof text !== "string" || !text.trim()) {
        throw new AiError("OpenRouter returned an empty answer.", {
          code: "OPENROUTER_EMPTY",
          kind: "unavailable",
          provider: PROVIDER,
          model,
        });
      }
      return {
        text: text.trim(),
        model: typeof data?.model === "string" && data.model ? data.model : model,
        usage: data?.usage
          ? {
              inputTokens: Number(data.usage.prompt_tokens) || undefined,
              outputTokens: Number(data.usage.completion_tokens) || undefined,
            }
          : undefined,
      };
    } catch (error) {
      last = error;
      if (error?.kind === "aborted" || error?.kind === "auth" || error?.kind === "invalid_request") throw error;
      // 429/model unavailable/5xx: try the next configured free model, up to the
      // bounded list. A global 429 will exhaust it quickly and fall back to Ollama.
    }
  }

  throw (
    last ||
    new AiError("No free OpenRouter model could answer.", {
      code: "OPENROUTER_UNAVAILABLE",
      kind: "unavailable",
      provider: PROVIDER,
    })
  );
}

async function listModels({ key, signal }) {
  if (!key) {
    throw new AiError("Add an OpenRouter API key first.", {
      code: "OPENROUTER_KEY_MISSING",
      kind: "not_configured",
      provider: PROVIDER,
    });
  }
  const { data } = await requestJson(MODELS_ENDPOINT, {
    headers: { Authorization: `Bearer ${key}` },
    signal,
    provider: "OpenRouter",
    timeoutMs: 30_000,
  });
  const models = [];
  for (const model of data?.data ?? []) {
    const id = typeof model?.id === "string" ? model.id : "";
    if (!isFreeModel(id)) continue;
    const prompt = Number(model?.pricing?.prompt);
    const completion = Number(model?.pricing?.completion);
    if (Number.isFinite(prompt) && prompt > 0) continue;
    if (Number.isFinite(completion) && completion > 0) continue;
    models.push(id);
  }
  return [...new Set(models)].sort();
}

async function test({ settings, key, signal }) {
  const started = Date.now();
  const models = await listModels({ key, signal });
  const configured = freeModels(settings);
  return {
    ok: true,
    latencyMs: Date.now() - started,
    model: configured[0],
    models,
    configured: configured.length > 0,
  };
}

module.exports = { id: PROVIDER, chat, listModels, test };
