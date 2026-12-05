/** Small HTTP client shared by providers: timeout, cancellation and bounded retries. */

const { AiError, fromHttp, isRecoverable } = require("./errors.js");

const DEFAULT_TIMEOUT_MS = 45_000;

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new AiError("The request was cancelled.", { code: "AI_ABORTED", kind: "aborted" }));
      return;
    }
    const timer = setTimeout(resolve, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new AiError("The request was cancelled.", { code: "AI_ABORTED", kind: "aborted" }));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function requestJson(url, options = {}) {
  const {
    method = "GET",
    headers = {},
    body,
    signal,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    provider = "AI",
    model,
  } = options;

  if (signal?.aborted) {
    throw new AiError("The request was cancelled.", {
      code: "AI_ABORTED",
      kind: "aborted",
      provider,
      model,
    });
  }

  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      method,
      headers,
      body,
      signal: controller.signal,
      redirect: "error",
    });
    const raw = await response.text();
    let data = null;
    if (raw) {
      try {
        data = JSON.parse(raw);
      } catch {
        if (response.ok) {
          throw new AiError(`${provider} returned a response that is not JSON.`, {
            code: "AI_INVALID_JSON",
            kind: "unknown",
            status: response.status,
            provider,
            model,
          });
        }
      }
    }
    if (!response.ok) {
      throw fromHttp(provider, response.status, data, response.headers.get("retry-after"));
    }
    return { data, response };
  } catch (error) {
    if (error instanceof AiError) throw error;
    if (controller.signal.aborted) {
      if (signal?.aborted) {
        throw new AiError("The request was cancelled.", {
          code: "AI_ABORTED",
          kind: "aborted",
          provider,
          model,
        });
      }
      throw new AiError(`${provider} timed out.`, {
        code: "AI_TIMEOUT",
        kind: "timeout",
        provider,
        model,
      });
    }
    throw new AiError(`Could not reach ${provider}.`, {
      code: "AI_NETWORK",
      kind: "network",
      provider,
      model,
    });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

/** One retry for 5xx/timeouts/network; 429 is handled by the provider manager. */
async function withRetries(operation, options = {}) {
  const { retries = 1, signal, provider = "AI", model } = options;
  let last;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      last = error;
      if (
        !isRecoverable(error) ||
        error.kind === "rate_limit" ||
        signal?.aborted ||
        attempt === retries
      ) {
        throw error;
      }
      const delay = error.retryAfterMs ?? Math.min(8000, 400 * 2 ** attempt + Math.random() * 200);
      await sleep(delay, signal);
    }
  }
  throw last;
}

module.exports = { requestJson, withRetries, sleep, DEFAULT_TIMEOUT_MS };
