/** Ollama adapter: loopback only, no API key, explicit model downloads only. */

const { AiError, fromHttp } = require("../errors.js");
const { requestJson, withRetries } = require("../http.js");

const PROVIDER = "ollama";

function normalizeBase(url) {
  try {
    const parsed = new URL(String(url || "").trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    const host = parsed.hostname.replace(/^\[|\]$/g, "");
    if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1") return null;
    if (parsed.username || parsed.password) return null;
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return null;
  }
}

function modelName(settings, override) {
  if (typeof override === "string" && override.trim()) return override.trim();
  return typeof settings?.ollama?.model === "string" ? settings.ollama.model.trim() : "";
}

function sameModelName(left, right) {
  const normalize = (value) => (String(value).endsWith(":latest") ? String(value).slice(0, -":latest".length) : String(value));
  return normalize(left) === normalize(right);
}

function isValidModelName(value) {
  if (typeof value !== "string") return false;
  const model = value.trim();
  if (!model || model.length > 160 || model.includes("..")) return false;
  return /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(model);
}

function abortError(model) {
  return new AiError("The model download was cancelled.", {
    code: "AI_ABORTED",
    kind: "aborted",
    provider: PROVIDER,
    model,
  });
}

async function listModels({ settings, signal }) {
  const base = normalizeBase(settings?.ollama?.url);
  if (!base) {
    throw new AiError("Use a loopback Ollama URL such as http://127.0.0.1:11434.", {
      code: "OLLAMA_URL_INVALID",
      kind: "not_configured",
      provider: PROVIDER,
    });
  }
  const { data } = await requestJson(`${base}/api/tags`, {
    signal,
    provider: "Ollama",
    timeoutMs: 10_000,
  });
  return [...new Set((data?.models ?? []).map((model) => model?.name).filter(Boolean))].sort();
}

async function pullModel({ settings, model: input, signal, onProgress }) {
  const base = normalizeBase(settings?.ollama?.url);
  if (!base) {
    throw new AiError("Use a loopback Ollama URL such as http://127.0.0.1:11434.", {
      code: "OLLAMA_URL_INVALID",
      kind: "not_configured",
      provider: PROVIDER,
    });
  }
  const model = typeof input === "string" ? input.trim() : "";
  if (!isValidModelName(model)) {
    throw new AiError("Use a valid Ollama model name, such as llama3.2:1b.", {
      code: "OLLAMA_MODEL_INVALID",
      kind: "invalid_request",
      provider: PROVIDER,
      model,
    });
  }
  if (signal?.aborted) throw abortError(model);

  let response;
  try {
    response = await fetch(`${base}/api/pull`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, stream: true }),
      signal,
      redirect: "error",
    });
  } catch {
    if (signal?.aborted) throw abortError(model);
    throw new AiError("Could not reach Ollama. Install it and run it on this computer, then retry.", {
      code: "OLLAMA_UNAVAILABLE",
      kind: "network",
      provider: PROVIDER,
      model,
    });
  }

  if (!response.ok) {
    let data = null;
    try {
      const raw = await response.text();
      data = raw ? JSON.parse(raw) : null;
    } catch {
      /* Keep the HTTP status as the actionable error. */
    }
    throw fromHttp("Ollama", response.status, data, response.headers?.get?.("retry-after") ?? null);
  }
  if (!response.body) {
    throw new AiError("Ollama did not return a download stream.", {
      code: "OLLAMA_STREAM_MISSING",
      kind: "unavailable",
      provider: PROVIDER,
      model,
    });
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let last = { status: "Starting download…", completed: 0, total: 0 };
  const consume = (line) => {
    if (!line.trim()) return;
    let data;
    try {
      data = JSON.parse(line);
    } catch {
      return;
    }
    if (typeof data?.error === "string" && data.error.trim()) {
      throw new AiError(`Ollama could not download the model: ${data.error.trim().slice(0, 300)}`, {
        code: "OLLAMA_PULL_FAILED",
        kind: "unavailable",
        provider: PROVIDER,
        model,
      });
    }
    last = {
      status: typeof data?.status === "string" && data.status.trim() ? data.status.trim() : last.status,
      completed: Number.isFinite(Number(data?.completed)) ? Number(data.completed) : last.completed,
      total: Number.isFinite(Number(data?.total)) ? Number(data.total) : last.total,
    };
    onProgress?.(last);
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) consume(line);
    }
    buffer += decoder.decode();
    if (buffer.trim()) consume(buffer);
  } catch (error) {
    if (error instanceof AiError) throw error;
    if (signal?.aborted) throw abortError(model);
    throw new AiError("The Ollama download stopped before it finished.", {
      code: "OLLAMA_PULL_FAILED",
      kind: "network",
      provider: PROVIDER,
      model,
    });
  } finally {
    reader.releaseLock();
  }

  return { model, status: last.status };
}

async function chat({ messages, settings, signal, model: modelOverride }) {
  const base = normalizeBase(settings?.ollama?.url);
  if (!base) {
    throw new AiError("Use a loopback Ollama URL such as http://127.0.0.1:11434.", {
      code: "OLLAMA_URL_INVALID",
      kind: "not_configured",
      provider: PROVIDER,
    });
  }
  const model = modelName(settings, modelOverride);
  if (!model) {
    throw new AiError("Choose an installed Ollama model first.", {
      code: "OLLAMA_MODEL_MISSING",
      kind: "not_configured",
      provider: PROVIDER,
    });
  }

  try {
    const { data } = await withRetries(
      () =>
        requestJson(`${base}/api/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model,
            messages,
            stream: false,
            options: { temperature: 0.2 },
          }),
          signal,
          provider: "Ollama",
          model,
          timeoutMs: 120_000,
        }),
      { retries: 0, signal, provider: PROVIDER, model },
    );
    const text = data?.message?.content;
    if (typeof text !== "string" || !text.trim()) {
      throw new AiError("Ollama returned an empty answer.", {
        code: "OLLAMA_EMPTY",
        kind: "unavailable",
        provider: PROVIDER,
        model,
      });
    }
    return {
      text: text.trim(),
      model,
      usage: data?.prompt_eval_count || data?.eval_count
        ? {
            inputTokens: Number(data.prompt_eval_count) || undefined,
            outputTokens: Number(data.eval_count) || undefined,
          }
        : undefined,
    };
  } catch (error) {
    if (error?.status === 404) {
      throw new AiError(`Ollama does not have the model “${model}”. Run: ollama pull ${model}`, {
        code: "OLLAMA_MODEL_NOT_INSTALLED",
        kind: "model_unavailable",
        status: 404,
        provider: PROVIDER,
        model,
      });
    }
    throw error;
  }
}

async function test({ settings, signal }) {
  const started = Date.now();
  const models = await listModels({ settings, signal });
  const model = modelName(settings);
  return {
    ok: true,
    latencyMs: Date.now() - started,
    model,
    models,
    configured: models.some((name) => sameModelName(name, model)),
  };
}

module.exports = { id: PROVIDER, chat, listModels, test, pullModel, isValidModelName, normalizeBase };
