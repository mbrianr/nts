/** Ordered, non-parallel provider fallback with cancellation and local usage limits. */

const { AiError } = require("./errors.js");
const { normalizeAiSettings, isFreeModel } = require("./settings.js");

const ORDER = Object.freeze(["gemini", "openrouter", "ollama"]);
const AUTO_LIMITS = Object.freeze({ openrouter: 6, ollama: 5 });

function attemptOf(provider, outcome, extra = {}) {
  return {
    provider,
    outcome,
    ...(typeof extra.model === "string" && extra.model ? { model: extra.model } : {}),
    ...(typeof extra.code === "string" ? { code: extra.code } : {}),
    ...(Number.isFinite(extra.status) ? { status: extra.status } : {}),
    ...(typeof extra.message === "string" ? { message: extra.message.slice(0, 300) } : {}),
  };
}

function unique(values) {
  return [...new Set(values.filter(Boolean))];
}

function createProviderManager({ providers, keyStore, usageLog, now = Date.now }) {
  for (const provider of ORDER) {
    if (!providers?.[provider]) throw new Error(`Missing AI provider: ${provider}`);
  }
  if (!keyStore) throw new Error("A key store is required.");
  if (!usageLog) throw new Error("A usage log is required.");

  function keyFor(accountKey, provider) {
    if (provider === "ollama") return "";
    try {
      return keyStore.getKey(accountKey, provider);
    } catch {
      return "";
    }
  }

  async function automaticModels(provider, settings, key, signal) {
    if (provider === "gemini") {
      const selected = settings.manualModels
        .filter((entry) => entry.provider === "gemini")
        .map((entry) => entry.model);
      return unique(selected.length ? selected : [settings.gemini.model]);
    }
    if (provider === "openrouter") {
      let available = [];
      try {
        available = await providers.openrouter.listModels({ key, signal });
      } catch {
        /* The stored free list is only a fallback when the live catalog is unavailable. */
      }
      const free = Array.isArray(available) ? available.filter(isFreeModel) : [];
      if (free.length) return unique(free).slice(0, AUTO_LIMITS.openrouter);
      return settings.openrouter.models.filter(isFreeModel).slice(0, AUTO_LIMITS.openrouter);
    }

    let installed = [];
    try {
      installed = await providers.ollama.listModels({ settings, signal });
    } catch {
      /* Let the configured model produce the actionable Ollama error. */
    }
    return unique([settings.ollama.model, ...installed]).slice(0, AUTO_LIMITS.ollama);
  }

  async function chat({ accountKey, messages, settings: input, signal }) {
    const settings = normalizeAiSettings(input);
    const attempts = [];
    let lastError;

    function ready(provider) {
      const config = settings[provider];
      if (!config?.enabled) {
        attempts.push(attemptOf(provider, "disabled"));
        return null;
      }
      if (provider !== "ollama" && !settings.allowCloud) {
        attempts.push(attemptOf(provider, "cloud_disabled"));
        return null;
      }
      if (settings.dailyRequestLimit > 0 && usageLog.count(accountKey, provider, now()) >= settings.dailyRequestLimit) {
        attempts.push(attemptOf(provider, "daily_limit"));
        return null;
      }
      const key = keyFor(accountKey, provider);
      if (provider !== "ollama" && !key) {
        attempts.push(attemptOf(provider, "no_key"));
        lastError = new AiError(`Add a ${provider === "gemini" ? "Gemini" : "OpenRouter"} API key first.`, {
          code: `${provider.toUpperCase()}_KEY_MISSING`,
          kind: "not_configured",
          provider,
        });
        return null;
      }
      return { key };
    }

    async function call(provider, model, key) {
      const attemptStarted = now();
      try {
        const result = await providers[provider].chat({
          messages,
          settings,
          key,
          signal,
          model,
        });
        usageLog.append(accountKey, {
          provider,
          model: result.model,
          outcome: "ok",
          durationMs: now() - attemptStarted,
          at: now(),
        });
        return {
          ok: true,
          provider,
          model: result.model,
          text: result.text,
          usage: result.usage,
          durationMs: now() - attemptStarted,
          attempts,
        };
      } catch (error) {
        lastError = error;
        attempts.push(attemptOf(provider, "error", {
          model,
          code: error?.code,
          status: error?.status,
          message: error?.message,
        }));
        usageLog.append(accountKey, {
          provider,
          model,
          outcome: "error",
          code: error?.code,
          status: error?.status,
          durationMs: now() - attemptStarted,
          at: now(),
          reason: error?.kind,
        });

        if (error?.kind === "aborted" || error?.kind === "invalid_request") throw error;
        return null;
      }
    }

    if (settings.mode === "manual") {
      for (const entry of settings.manualModels) {
        const access = ready(entry.provider);
        if (!access) continue;
        const result = await call(entry.provider, entry.model, access.key);
        if (result) return result;
      }
    } else {
      for (const provider of ORDER) {
        const access = ready(provider);
        if (!access) continue;
        const models = await automaticModels(provider, settings, access.key, signal);
        if (!models.length) {
          attempts.push(attemptOf(provider, "no_model"));
          lastError = new AiError(`No model is available for ${provider}.`, {
            code: "AI_NO_MODEL",
            kind: "not_configured",
            provider,
          });
          if (!settings.fallback) throw lastError;
          continue;
        }

        for (const model of models) {
          const result = await call(provider, model, access.key);
          if (result) return result;
          if (!settings.fallback) throw lastError;
        }
      }
    }

    if (!attempts.some((attempt) => attempt.outcome === "error" || attempt.outcome === "no_key")) {
      throw new AiError("No AI provider is configured. Add a key or enable Ollama.", {
        code: "AI_NOT_CONFIGURED",
        kind: "not_configured",
        attempts,
      });
    }
    throw new AiError(
      lastError?.message || "No AI provider could complete the request.",
      {
        code: "AI_ALL_FAILED",
        kind: "unavailable",
        attempts,
        status: lastError?.status,
      },
    );
  }

  async function test({ accountKey, provider, settings: input, signal }) {
    if (!ORDER.includes(provider)) {
      throw new AiError("Unknown AI provider.", { code: "AI_INVALID_PROVIDER", kind: "invalid_request" });
    }
    const settings = normalizeAiSettings(input);
    if (!settings[provider]?.enabled) {
      throw new AiError("Enable that provider first.", {
        code: "AI_PROVIDER_DISABLED",
        kind: "not_configured",
        provider,
      });
    }
    if (provider !== "ollama" && !settings.allowCloud) {
      throw new AiError("Enable cloud providers before testing this one.", {
        code: "AI_CLOUD_DISABLED",
        kind: "not_configured",
        provider,
      });
    }
    const key = keyFor(accountKey, provider);
    if (provider !== "ollama" && !key) {
      throw new AiError("Add an API key first.", {
        code: "AI_KEY_MISSING",
        kind: "not_configured",
        provider,
      });
    }
    return providers[provider].test({ settings, key, signal });
  }

  async function listModels({ accountKey, provider, settings: input, signal }) {
    if (!ORDER.includes(provider)) {
      throw new AiError("Unknown AI provider.", { code: "AI_INVALID_PROVIDER", kind: "invalid_request" });
    }
    const settings = normalizeAiSettings(input);
    if (provider !== "ollama" && !settings.allowCloud) {
      throw new AiError("Enable cloud providers first.", {
        code: "AI_CLOUD_DISABLED",
        kind: "not_configured",
        provider,
      });
    }
    const key = keyFor(accountKey, provider);
    if (provider !== "ollama" && !key) {
      throw new AiError("Add an API key first.", {
        code: "AI_KEY_MISSING",
        kind: "not_configured",
        provider,
      });
    }
    return providers[provider].listModels({ settings, key, signal });
  }

  return { chat, test, listModels, order: ORDER, autoLimits: AUTO_LIMITS };
}

module.exports = { createProviderManager, ORDER, AUTO_LIMITS };
