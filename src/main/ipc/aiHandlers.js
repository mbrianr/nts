const { ipcMain } = require("electron");
const { aiManager, aiKeyStore, aiUsageLog, aiProviders, aiEmbeddingManager } = require("../ai/index.js");
const { normalizeAiSettings, normalizeMessages, PROVIDERS } = require("../ai/settings.js");
const { AiError } = require("../ai/errors.js");
const { apiRequest } = require("../apiProxy.js");

const activeRequests = new Map();
const activePulls = new Map();

function validAccountKey(value) {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 320;
}

function accountFrom(payload) {
  return validAccountKey(payload?.accountKey) ? payload.accountKey : null;
}

function providerFrom(payload) {
  return PROVIDERS.includes(payload?.provider) ? payload.provider : null;
}

function settingsFrom(payload) {
  return payload?.settings && typeof payload.settings === "object" ? payload.settings : {};
}

function requestKey(accountKey, requestId) {
  return `${accountKey}:${requestId}`;
}

function validRequestId(value) {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{8,80}$/.test(value);
}

function mirrorUsage(result) {
  if (!result?.provider) return;
  void apiRequest("/ai/usage", {
    method: "POST",
    body: JSON.stringify({
      provider: result.provider,
      model: result.model ?? "",
      outcome: "ok",
      durationMs: result.durationMs ?? 0,
    }),
  }).catch(() => {
    /* Offline or signed out: the local usage log remains authoritative. */
  });
}

function mirrorError(error) {
  const attempts = Array.isArray(error?.attempts) ? error.attempts : [];
  const failed = attempts.filter((attempt) => attempt?.provider).slice(-1)[0];
  if (!failed) return;
  void apiRequest("/ai/usage", {
    method: "POST",
    body: JSON.stringify({
      provider: failed.provider,
      model: "",
      outcome: "error",
      code: failed.code,
      status: failed.status,
      reason: failed.message,
    }),
  }).catch(() => {
    /* Offline or signed out: the local usage log remains authoritative. */
  });
}

function errorResult(error) {
  const safe = error instanceof AiError ? error : null;
  return {
    ok: false,
    error: error instanceof Error ? error.message : "The AI request failed.",
    code: safe?.code ?? "AI_ERROR",
    kind: safe?.kind ?? "unknown",
    ...(Number.isFinite(safe?.status) ? { status: safe.status } : {}),
    ...(Array.isArray(safe?.attempts) ? { attempts: safe.attempts } : {}),
  };
}

function registerAiHandlers() {
  ipcMain.handle("ai-keys-status", (_event, payload) => {
    const accountKey = accountFrom(payload);
    if (!accountKey) return { ok: false, error: "A valid account is required." };
    try {
      return { ok: true, keys: aiKeyStore.keyStatus(accountKey) };
    } catch (error) {
      return errorResult(error);
    }
  });

  ipcMain.handle("ai-set-key", (_event, payload) => {
    const accountKey = accountFrom(payload);
    const provider = providerFrom(payload);
    if (!accountKey || !provider) return { ok: false, error: "A valid account and provider are required." };
    try {
      aiKeyStore.setKey(accountKey, provider, payload?.key);
      return { ok: true, keys: aiKeyStore.keyStatus(accountKey) };
    } catch (error) {
      return errorResult(error);
    }
  });

  ipcMain.handle("ai-save-settings", async (_event, payload) => {
    const accountKey = accountFrom(payload);
    if (!accountKey) return { ok: false, error: "A valid account is required." };
    try {
      const settings = normalizeAiSettings(settingsFrom(payload));
      await apiRequest("/ai/settings", {
        method: "PUT",
        body: JSON.stringify({ settings }),
      });
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : "Could not save AI settings." };
    }
  });

  ipcMain.handle("ai-clear-key", (_event, payload) => {
    const accountKey = accountFrom(payload);
    const provider = providerFrom(payload);
    if (!accountKey || !provider) return { ok: false, error: "A valid account and provider are required." };
    try {
      aiKeyStore.clearKey(accountKey, provider);
      return { ok: true, keys: aiKeyStore.keyStatus(accountKey) };
    } catch (error) {
      return errorResult(error);
    }
  });

  ipcMain.handle("ai-test", async (_event, payload) => {
    const accountKey = accountFrom(payload);
    const provider = providerFrom(payload);
    if (!accountKey || !provider) return { ok: false, error: "A valid account and provider are required." };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45_000);
    try {
      return { ok: true, ...(await aiManager.test({ accountKey, provider, settings: settingsFrom(payload), signal: controller.signal })) };
    } catch (error) {
      return errorResult(error);
    } finally {
      clearTimeout(timer);
    }
  });

  ipcMain.handle("ai-list-models", async (_event, payload) => {
    const accountKey = accountFrom(payload);
    const provider = providerFrom(payload);
    if (!accountKey || !provider) return { ok: false, error: "A valid account and provider are required." };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45_000);
    try {
      return { ok: true, models: await aiManager.listModels({ accountKey, provider, settings: settingsFrom(payload), signal: controller.signal }) };
    } catch (error) {
      return errorResult(error);
    } finally {
      clearTimeout(timer);
    }
  });

  ipcMain.handle("ai-ollama-pull", async (event, payload) => {
    const accountKey = accountFrom(payload);
    if (!accountKey) return { ok: false, error: "A valid account is required." };
    const requestId = typeof payload?.requestId === "string" ? payload.requestId : "";
    if (!validRequestId(requestId)) {
      return { ok: false, code: "AI_INVALID_REQUEST", error: "A valid request id is required." };
    }
    const model = typeof payload?.model === "string" ? payload.model.trim() : "";
    if (!model) return { ok: false, error: "Choose an Ollama model first." };
    const key = requestKey(accountKey, requestId);
    if (activePulls.has(key)) {
      return { ok: false, code: "AI_DUPLICATE_REQUEST", error: "That model download is already running." };
    }

    const controller = new AbortController();
    activePulls.set(key, controller);
    try {
      const result = await aiProviders.ollama.pullModel({
        settings: normalizeAiSettings(settingsFrom(payload)),
        model,
        signal: controller.signal,
        onProgress: (progress) => {
          if (!event.sender.isDestroyed()) {
            event.sender.send("ai-ollama-pull-progress", { requestId, model, ...progress });
          }
        },
      });
      return { ok: true, ...result };
    } catch (error) {
      if (error?.kind === "aborted") {
        return { ok: false, code: "AI_ABORTED", kind: "aborted", canceled: true, error: "The model download was cancelled." };
      }
      return errorResult(error);
    } finally {
      activePulls.delete(key);
    }
  });

  ipcMain.handle("ai-ollama-pull-cancel", (_event, payload) => {
    const accountKey = accountFrom(payload);
    const requestId = typeof payload?.requestId === "string" ? payload.requestId : "";
    if (!accountKey || !requestId) return { ok: false, error: "A valid account and request id are required." };
    const controller = activePulls.get(requestKey(accountKey, requestId));
    if (controller) controller.abort();
    return { ok: true };
  });

  ipcMain.handle("ai-chat", async (_event, payload) => {
    const accountKey = accountFrom(payload);
    if (!accountKey) return { ok: false, error: "A valid account is required." };
    const requestId = typeof payload?.requestId === "string" ? payload.requestId : "";
    if (!/^[a-zA-Z0-9_-]{8,80}$/.test(requestId)) {
      return { ok: false, code: "AI_INVALID_REQUEST", error: "A valid request id is required." };
    }
    const messages = normalizeMessages(payload?.messages);
    if (!messages.length) {
      return { ok: false, code: "AI_INVALID_REQUEST", error: "At least one message is required." };
    }
    const key = requestKey(accountKey, requestId);
    if (activeRequests.has(key)) {
      return { ok: false, code: "AI_DUPLICATE_REQUEST", error: "That request is already running." };
    }

    const controller = new AbortController();
    activeRequests.set(key, controller);
    try {
      const result = await aiManager.chat({
        accountKey,
        messages,
        settings: settingsFrom(payload),
        signal: controller.signal,
      });
      mirrorUsage(result);
      return result;
    } catch (error) {
      mirrorError(error);
      if (error?.kind === "aborted") {
        return { ok: false, code: "AI_ABORTED", kind: "aborted", canceled: true, error: "The request was cancelled." };
      }
      return errorResult(error);
    } finally {
      activeRequests.delete(key);
    }
  });

  ipcMain.handle("ai-embed", async (_event, payload) => {
    const accountKey = accountFrom(payload);
    if (!accountKey) return { ok: false, error: "A valid account is required." };
    const requestId = typeof payload?.requestId === "string" ? payload.requestId : "";
    if (!validRequestId(requestId)) {
      return { ok: false, code: "AI_INVALID_REQUEST", error: "A valid request id is required." };
    }
    const key = requestKey(accountKey, requestId);
    if (activeRequests.has(key)) {
      return { ok: false, code: "AI_DUPLICATE_REQUEST", error: "That request is already running." };
    }

    const controller = new AbortController();
    activeRequests.set(key, controller);
    try {
      const result = await aiEmbeddingManager.embed({
        accountKey,
        items: payload?.items,
        settings: settingsFrom(payload),
        signal: controller.signal,
      });
      return { ok: true, ...result };
    } catch (error) {
      if (error?.kind === "aborted") {
        return {
          ok: false,
          code: "AI_ABORTED",
          kind: "aborted",
          canceled: true,
          error: "The embedding request was cancelled.",
        };
      }
      return errorResult(error);
    } finally {
      activeRequests.delete(key);
    }
  });

  ipcMain.handle("ai-cancel", (_event, payload) => {
    const accountKey = accountFrom(payload);
    const requestId = typeof payload?.requestId === "string" ? payload.requestId : "";
    if (!accountKey || !requestId) return { ok: false, error: "A valid account and request id are required." };
    const controller = activeRequests.get(requestKey(accountKey, requestId));
    if (controller) controller.abort();
    return { ok: true };
  });

  ipcMain.handle("ai-usage", (_event, payload) => {
    const accountKey = accountFrom(payload);
    if (!accountKey) return { ok: false, error: "A valid account is required." };
    return { ok: true, ...aiUsageLog.get(accountKey) };
  });
}

module.exports = { registerAiHandlers };
