/** Stable error taxonomy shared by every AI provider. */

class AiError extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = "AiError";
    this.code = options.code || "AI_ERROR";
    this.kind = options.kind || "unknown";
    this.status = options.status;
    this.provider = options.provider;
    this.model = options.model;
    this.retryAfterMs = options.retryAfterMs;
    this.attempts = options.attempts;
  }
}

function parseRetryAfter(value) {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 30_000);
  const date = Date.parse(value);
  if (Number.isFinite(date)) return Math.max(0, Math.min(date - Date.now(), 30_000));
  return undefined;
}

function errorDetail(body) {
  if (!body || typeof body !== "object") return "";
  const candidates = [
    body.error?.message,
    body.error?.metadata?.raw,
    body.message,
    body.detail,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim().slice(0, 300);
  }
  return "";
}

function fromHttp(provider, status, body, retryAfterHeader) {
  let kind = "unknown";
  if (status === 401 || status === 403) kind = "auth";
  else if (status === 400 || status === 422) kind = "invalid_request";
  else if (status === 404) kind = "model_unavailable";
  else if (status === 429) kind = "rate_limit";
  else if (status >= 500) kind = "unavailable";

  const detail = errorDetail(body);
  return new AiError(
    `${provider} answered HTTP ${status}${detail ? `: ${detail}` : "."}`,
    {
      code: `${String(provider).toUpperCase()}_${status}`,
      kind,
      status,
      provider,
      retryAfterMs: parseRetryAfter(retryAfterHeader),
    },
  );
}

function isRecoverable(error) {
  return ["rate_limit", "unavailable", "timeout", "network", "model_unavailable"].includes(error?.kind);
}

module.exports = { AiError, fromHttp, isRecoverable, parseRetryAfter };
