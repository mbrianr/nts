/** Renderer client for the main-process AI manager. No keys or network calls here. */

import type { AiProviderId, AiSettings } from "./types";

export const AI_PROVIDER_ORDER: AiProviderId[] = ["gemini", "openrouter", "ollama"];

export const AI_PROVIDER_LABEL: Record<AiProviderId, string> = {
  gemini: "Gemini",
  openrouter: "OpenRouter",
  ollama: "Ollama",
};

export function isFreeModel(id: string): boolean {
  return id.endsWith(":free") || id === "openrouter/free";
}

export const AI_PROVIDER_GROUP_LABEL: Record<AiProviderId, string> = {
  gemini: "Gemini",
  openrouter: "OpenRouter · free models",
  ollama: "Local models (Ollama)",
};

export const DEFAULT_GEMINI_MODEL = "gemini-3.8-flash";
export const DEFAULT_OPENROUTER_MODELS = [
  "baidu/ernie-5.5-flash-preview:free",
  "google/gemma-4-26b-a4b-it:free",
  "liquid/lfm-3-1.7b:free",
  "google/gemma-4-31b-it:free",
  "openrouter/free",
];
export const DEFAULT_OLLAMA_MODEL = "llama3.2";

export interface AiModelOption {
  provider: AiProviderId;
  id: string;
  label: string;
  size?: string;
  note?: string;
}

/** Curated names; Gemini/OpenRouter are free-tier or :free models, Ollama runs locally. */
export const AI_MODEL_CATALOG: Record<AiProviderId, AiModelOption[]> = {
  gemini: [
    {
      provider: "gemini",
      id: DEFAULT_GEMINI_MODEL,
      label: "Gemini 3.8 Flash",
      size: "Flash",
      note: "Default free-tier model",
    },
  ],
  openrouter: [
    {
      provider: "openrouter",
      id: "baidu/ernie-5.5-flash-preview:free",
      label: "Baidu ERNIE 5.5 Flash Preview",
      size: "Flash",
      note: "Fast, 1M context",
    },
    {
      provider: "openrouter",
      id: "google/gemma-4-26b-a4b-it:free",
      label: "Gemma 4 26B A4B",
      size: "26B",
      note: "Medium mixture-of-experts",
    },
    {
      provider: "openrouter",
      id: "liquid/lfm-3-1.7b:free",
      label: "Liquid LFM3 1.7B",
      size: "1.7B",
      note: "Small and fast",
    },
    {
      provider: "openrouter",
      id: "google/gemma-4-31b-it:free",
      label: "Gemma 4 31B",
      size: "31B",
      note: "Larger, higher quality",
    },
    {
      provider: "openrouter",
      id: "openrouter/free",
      label: "OpenRouter Free Router",
      size: "Auto",
      note: "Chooses an available free model",
    },
  ],
  ollama: [
    {
      provider: "ollama",
      id: "llama3.2:1b",
      label: "Llama 3.2 1B",
      size: "~1.3 GB",
      note: "Smallest; best for low-RAM PCs",
    },
    {
      provider: "ollama",
      id: DEFAULT_OLLAMA_MODEL,
      label: "Llama 3.2 3B",
      size: "~2.0 GB",
      note: "Balanced default",
    },
    {
      provider: "ollama",
      id: "llama3.1:8b",
      label: "Llama 3.1 8B",
      size: "~4.7 GB",
      note: "Higher quality; needs more RAM",
    },
  ],
};

export const OLLAMA_MODEL_CATALOG = AI_MODEL_CATALOG.ollama;

export interface AiChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface AiUsage {
  inputTokens?: number;
  outputTokens?: number;
}

export interface AiAttempt {
  provider: AiProviderId;
  outcome: string;
  model?: string;
  code?: string;
  status?: number;
  message?: string;
}

export interface AiResult {
  ok: boolean;
  provider?: AiProviderId;
  model?: string;
  text?: string;
  usage?: AiUsage;
  attempts?: AiAttempt[];
  durationMs?: number;
  error?: string;
  code?: string;
  kind?: string;
  canceled?: boolean;
}

export interface AiTestResult extends AiResult {
  latencyMs?: number;
  models?: string[];
  configured?: boolean;
}

export interface AiKeyStatus {
  ok: boolean;
  keys?: { gemini: boolean; openrouter: boolean };
  error?: string;
}

export interface OllamaPullProgress {
  requestId: string;
  model: string;
  status?: string;
  completed?: number;
  total?: number;
}

export interface OllamaPullResult {
  ok: boolean;
  model?: string;
  status?: string;
  error?: string;
  code?: string;
  kind?: string;
  canceled?: boolean;
}

function bridge() {
  return typeof window !== "undefined" ? window.api : undefined;
}

const UNAVAILABLE = "The AI bridge is unavailable.";

export async function aiKeysStatus(accountKey: string): Promise<AiKeyStatus> {
  try {
    if (!bridge()?.aiKeysStatus) return { ok: false, error: UNAVAILABLE };
    return await window.api.aiKeysStatus(accountKey);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : UNAVAILABLE };
  }
}

export async function aiSetKey(
  accountKey: string,
  provider: "gemini" | "openrouter",
  key: string,
): Promise<AiKeyStatus> {
  try {
    if (!bridge()?.aiSetKey) return { ok: false, error: UNAVAILABLE };
    return await window.api.aiSetKey(accountKey, provider, key);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : UNAVAILABLE };
  }
}

export async function aiClearKey(
  accountKey: string,
  provider: "gemini" | "openrouter",
): Promise<AiKeyStatus> {
  try {
    if (!bridge()?.aiClearKey) return { ok: false, error: UNAVAILABLE };
    return await window.api.aiClearKey(accountKey, provider);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : UNAVAILABLE };
  }
}

export async function aiTest(
  accountKey: string,
  provider: AiProviderId,
  settings: AiSettings,
): Promise<AiTestResult> {
  try {
    if (!bridge()?.aiTest) return { ok: false, error: UNAVAILABLE };
    return await window.api.aiTest(accountKey, provider, settings);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : UNAVAILABLE };
  }
}

export async function aiListModels(
  accountKey: string,
  provider: AiProviderId,
  settings: AiSettings,
): Promise<AiTestResult> {
  try {
    if (!bridge()?.aiListModels) return { ok: false, error: UNAVAILABLE };
    return await window.api.aiListModels(accountKey, provider, settings);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : UNAVAILABLE };
  }
}

export async function aiOllamaPull(
  accountKey: string,
  settings: AiSettings,
  model: string,
  requestId: string,
): Promise<OllamaPullResult> {
  try {
    if (!bridge()?.aiOllamaPull) return { ok: false, error: UNAVAILABLE };
    return await window.api.aiOllamaPull(accountKey, settings, model, requestId);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : UNAVAILABLE };
  }
}

export async function aiOllamaPullCancel(
  accountKey: string,
  requestId: string,
): Promise<{ ok: boolean; error?: string }> {
  try {
    if (!bridge()?.aiOllamaPullCancel) return { ok: false, error: UNAVAILABLE };
    return await window.api.aiOllamaPullCancel(accountKey, requestId);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : UNAVAILABLE };
  }
}

export function onOllamaPullProgress(callback: (progress: OllamaPullProgress) => void): () => void {
  try {
    if (!bridge()?.onOllamaPullProgress) return () => {};
    return window.api.onOllamaPullProgress(callback);
  } catch {
    return () => {};
  }
}

export interface AiChatPayload {
  accountKey: string;
  requestId: string;
  messages: AiChatMessage[];
  settings: AiSettings;
}

export async function aiChat(payload: AiChatPayload): Promise<AiResult> {
  try {
    if (!bridge()?.aiChat) return { ok: false, error: UNAVAILABLE };
    return await window.api.aiChat(payload);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : UNAVAILABLE };
  }
}

export async function aiSaveSettings(
  accountKey: string,
  settings: AiSettings,
): Promise<{ ok: boolean; error?: string }> {
  try {
    if (!bridge()?.aiSaveSettings) return { ok: false, error: UNAVAILABLE };
    return await window.api.aiSaveSettings(accountKey, settings);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : UNAVAILABLE };
  }
}

export async function aiCancel(accountKey: string, requestId: string): Promise<{ ok: boolean; error?: string }> {
  try {
    if (!bridge()?.aiCancel) return { ok: false, error: UNAVAILABLE };
    return await window.api.aiCancel(accountKey, requestId);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : UNAVAILABLE };
  }
}
