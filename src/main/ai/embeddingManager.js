/**
 * Optional Gemini embeddings for the Brain Graph IA index.
 *
 * Off by default and gated three times: the embeddings toggle, the cloud-consent
 * toggle and the provider toggle. Text only leaves the machine when all three
 * are on and a Gemini key exists; the renderer keeps the local hashed vectors
 * as its fallback, so search never depends on the network.
 */

const { AiError } = require("./errors.js");
const { normalizeAiSettings } = require("./settings.js");

const DEFAULT_MODEL = "gemini-embedding-001";
const DEFAULT_DIMENSIONS = 768;
/** Gemini accepts up to 100 inputs per batch; 50 keeps each request bounded. */
const BATCH_SIZE = 50;
/** Cap per IPC call so one rebuild cannot queue hundreds of requests. */
const MAX_ITEMS = 400;

function createEmbeddingManager({ providers, keyStore, cache, now = Date.now }) {
  function keyFor(accountKey) {
    try {
      return keyStore.getKey(accountKey, "gemini");
    } catch {
      return "";
    }
  }

  async function embed({ accountKey, items, settings: input, signal }) {
    const settings = normalizeAiSettings(input);
    const config = settings.embeddings ?? {};
    if (!config.enabled) {
      throw new AiError("Gemini embeddings are turned off.", {
        code: "AI_EMBEDDINGS_DISABLED",
        kind: "not_configured",
        provider: "gemini",
      });
    }
    if (!settings.allowCloud) {
      throw new AiError("Allow cloud providers before sending text to Gemini.", {
        code: "AI_CLOUD_DISABLED",
        kind: "not_configured",
        provider: "gemini",
      });
    }
    if (!settings.gemini?.enabled) {
      throw new AiError("Enable the Gemini provider first.", {
        code: "AI_PROVIDER_DISABLED",
        kind: "not_configured",
        provider: "gemini",
      });
    }
    const key = keyFor(accountKey);
    if (!key) {
      throw new AiError("Add a Gemini API key first.", {
        code: "GEMINI_KEY_MISSING",
        kind: "not_configured",
        provider: "gemini",
      });
    }

    const model = config.model || DEFAULT_MODEL;
    const dimensions = config.dimensions || DEFAULT_DIMENSIONS;
    const source = Array.isArray(items) ? items.slice(0, MAX_ITEMS) : [];

    const vectors = {};
    const pending = new Map();
    let cached = 0;
    for (const item of source) {
      const hash = typeof item?.hash === "string" ? item.hash.trim() : "";
      const text = typeof item?.text === "string" ? item.text : "";
      if (!hash || !text.trim()) continue;
      const hit = cache.get(model, dimensions, hash);
      if (hit) {
        vectors[hash] = hit;
        cached += 1;
        continue;
      }
      if (pending.has(hash)) continue;
      pending.set(hash, {
        hash,
        text: text.slice(0, 12_000),
        task: item.task === "query" ? "RETRIEVAL_QUERY" : "RETRIEVAL_DOCUMENT",
      });
    }

    const queue = [...pending.values()];
    let requested = 0;
    for (let start = 0; start < queue.length; start += BATCH_SIZE) {
      if (signal?.aborted) {
        throw new AiError("The request was cancelled.", {
          code: "AI_ABORTED",
          kind: "aborted",
          provider: "gemini",
          model,
        });
      }
      const batch = queue.slice(start, start + BATCH_SIZE);
      const result = await providers.gemini.embed({
        texts: batch.map((item) => item.text),
        tasks: batch.map((item) => item.task),
        model,
        dimensions,
        key,
        signal,
      });
      for (const [position, item] of batch.entries()) {
        const vector = result.vectors[position];
        if (!vector || vector.length !== dimensions) continue;
        const encoded = cache.encodeVector(vector);
        cache.set(model, dimensions, item.hash, encoded);
        vectors[item.hash] = encoded;
        requested += 1;
      }
    }

    return {
      model,
      dimensions,
      modelId: `${model}@${dimensions}`,
      vectors,
      cached,
      requested,
      stored: cache.size(),
      at: now(),
    };
  }

  return {
    embed,
    clearCache: () => cache.clear(),
    defaults: { model: DEFAULT_MODEL, dimensions: DEFAULT_DIMENSIONS, batchSize: BATCH_SIZE },
  };
}

module.exports = {
  createEmbeddingManager,
  DEFAULT_EMBEDDING_MODEL: DEFAULT_MODEL,
  DEFAULT_EMBEDDING_DIMENSIONS: DEFAULT_DIMENSIONS,
  EMBEDDING_BATCH_SIZE: BATCH_SIZE,
};
