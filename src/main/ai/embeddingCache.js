/**
 * Hash-keyed cache for remote embedding vectors.
 *
 * Vectors are normalised before storage, so int8 quantisation is enough for
 * ranking (cosine loses ~1e-3) and keeps the JSON store small: a 768-dimension
 * vector costs 768 bytes instead of ~6 KB of decimals.
 */

const Store = require("electron-store");

const MAX_ENTRIES = 4000;
const QUANTISATION = 127;

function toBase64(bytes) {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
}

function fromBase64(value) {
  return new Uint8Array(Buffer.from(value, "base64"));
}

function encodeVector(vector) {
  const quantised = new Int8Array(vector.length);
  for (let index = 0; index < vector.length; index += 1) {
    const value = Math.round(vector[index] * QUANTISATION);
    quantised[index] = Math.max(-QUANTISATION, Math.min(QUANTISATION, value));
  }
  return toBase64(new Uint8Array(quantised.buffer));
}

function decodeVector(value) {
  const bytes = fromBase64(value);
  const quantised = new Int8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const vector = new Float32Array(quantised.length);
  let sum = 0;
  for (let index = 0; index < quantised.length; index += 1) {
    vector[index] = quantised[index] / QUANTISATION;
    sum += vector[index] * vector[index];
  }
  const length = Math.sqrt(sum);
  if (length > 0) {
    for (let index = 0; index < vector.length; index += 1) vector[index] /= length;
  }
  return vector;
}

function createEmbeddingCache({ store }) {
  const loaded = store.get("index");
  let index = loaded && typeof loaded === "object" && !Array.isArray(loaded) ? loaded : {};

  function entryKey(model, dimensions, hash) {
    return `${model}|${dimensions}|${hash}`;
  }

  function get(model, dimensions, hash) {
    const value = index[entryKey(model, dimensions, hash)];
    return typeof value === "string" && value ? value : null;
  }

  function set(model, dimensions, hash, value) {
    index[entryKey(model, dimensions, hash)] = value;
    const keys = Object.keys(index);
    if (keys.length > MAX_ENTRIES) {
      for (const key of keys.slice(0, keys.length - MAX_ENTRIES)) delete index[key];
    }
    store.set("index", index);
  }

  function clear() {
    index = {};
    store.set("index", {});
  }

  function size() {
    return Object.keys(index).length;
  }

  return { get, set, clear, size, encodeVector, decodeVector, maxEntries: MAX_ENTRIES };
}

module.exports = { createEmbeddingCache, encodeVector, decodeVector, MAX_ENTRIES };
