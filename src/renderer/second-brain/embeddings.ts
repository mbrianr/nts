/**
 * Deterministic local embeddings for hybrid retrieval.
 *
 * Every document and query is turned into a fixed-size vector from hashed word
 * and character-trigram features. No model is downloaded and no request leaves
 * the machine, so enabling this costs nothing and works offline.
 *
 * Limitation: this is a lexical/subword space, not a neural embedding model. It
 * recovers misspellings, abbreviations and shared stems ("config" /
 * "configuration") that BM25 misses, but it does not understand synonyms.
 * A neural model such as Ollama's `nomic-embed-text` would be a separate,
 * explicitly enabled provider; the chat model is never reused for embeddings.
 */

import { tokenize } from "./text";

export const EMBEDDING_DIM = 256;
export const EMBEDDING_MODEL = "nts-hash-subword-v1";

/**
 * Character trigrams carry most of the signal, so a typo or a shared stem still
 * lands close; whole-word features keep an exact term closest. Each token's
 * trigram mass is normalised by word length so long words do not dominate.
 */
const TRIGRAM_WEIGHT = 2.5;

function fnv1a(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function addFeature(vector: Float32Array, feature: string, weight: number) {
  const hash = fnv1a(feature);
  const slot = hash % EMBEDDING_DIM;
  // Signed hashing keeps colliding features from always reinforcing each other.
  vector[slot] += (hash & 0x80000000) === 0 ? weight : -weight;
}

function addTokenFeatures(vector: Float32Array, token: string, weight: number) {
  addFeature(vector, `w:${token}`, weight);
  if (token.length < 3) return;
  const padded = `^${token}$`;
  const grams = padded.length - 2;
  const gramWeight = (weight * TRIGRAM_WEIGHT) / Math.sqrt(grams);
  for (let index = 0; index < grams; index++) {
    addFeature(vector, `g:${padded.slice(index, index + 3)}`, gramWeight);
  }
}

function normalize(vector: Float32Array): Float32Array {
  let sum = 0;
  for (let index = 0; index < vector.length; index++) sum += vector[index] * vector[index];
  const length = Math.sqrt(sum);
  if (length > 0) {
    for (let index = 0; index < vector.length; index++) vector[index] /= length;
  }
  return vector;
}

function vectorFromCounts(counts: Map<string, number>): Float32Array {
  const vector = new Float32Array(EMBEDDING_DIM);
  for (const [token, count] of counts) {
    addTokenFeatures(vector, token, 1 + Math.log(count));
  }
  return normalize(vector);
}

function addTokens(counts: Map<string, number>, tokens: string[], weight: number) {
  for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + weight);
}

/** Embeds a query or a passage. Same input always produces the same vector. */
export function embedText(value: string): Float32Array {
  const counts = new Map<string, number>();
  addTokens(counts, tokenize(value), 1);
  return vectorFromCounts(counts);
}

/** Embeds a document with the same field weighting the BM25 index uses. */
export function embedDocument(doc: { title: string; tags: string[]; text: string }): Float32Array {
  const counts = new Map<string, number>();
  addTokens(counts, tokenize(doc.title), 3);
  for (const tag of doc.tags) addTokens(counts, tokenize(tag), 4);
  addTokens(counts, tokenize(doc.text), 1);
  return vectorFromCounts(counts);
}

/** Cosine similarity of two normalised vectors; 0 when either is missing. */
export function cosineSimilarity(a: Float32Array | undefined, b: Float32Array | undefined): number {
  if (!a || !b || a.length !== b.length) return 0;
  let dot = 0;
  for (let index = 0; index < a.length; index++) dot += a[index] * b[index];
  return Math.max(0, Math.min(1, dot));
}
