/** Account-scoped persistence for the knowledge workspace. */

import { uid } from "./ids";
import { suggestionFingerprint } from "./agents";
import type {
  ActivityEvent,
  ActivityKind,
  Automation,
  BrainSettings,
  BrainStore,
  Suggestion,
} from "./types";

const STORAGE_PREFIX = "nts_brain_ia_v1:";
const MAX_ACTIVITY = 400;
const MAX_SUGGESTIONS = 500;
const MAX_VERSIONS = 80;
const MAX_CHAT = 200;
const MAX_RUNS = 60;

export const DEFAULT_SETTINGS: BrainSettings = {
  excludeNoteIds: [],
  redactSecrets: true,
  ai: {
    mode: "auto",
    manualProvider: "gemini",
    manualModels: [
      { provider: "gemini", model: "gemini-3.8-flash" },
      { provider: "openrouter", model: "baidu/ernie-5.5-flash-preview:free" },
    ],
    fallback: true,
    allowCloud: false,
    dailyRequestLimit: 30,
    gemini: { enabled: true, model: "gemini-3.8-flash" },
    openrouter: {
      enabled: true,
      models: [
        "baidu/ernie-5.5-flash-preview:free",
        "google/gemma-4-26b-a4b-it:free",
        "liquid/lfm-3-1.7b:free",
        "google/gemma-4-31b-it:free",
        "openrouter/free",
      ],
    },
    ollama: { enabled: false, url: "http://127.0.0.1:11434", model: "llama3.2" },
    // Off by default: enabling this sends note text to Google for vectors.
    embeddings: { enabled: false, model: "gemini-embedding-001", dimensions: 768 },
  },
  aiBrain: { enabled: true, rootFolder: "AI Brain", reviewFolder: "project", maxIdeas: 5 },
  // Both off by default: the review queue stays a human decision until asked otherwise.
  automation: { autoTriage: false, autoResearch: false, autoIdeas: false },
};

export function defaultSettings(): BrainSettings {
  return {
    excludeNoteIds: [],
    redactSecrets: true,
    ai: {
      ...DEFAULT_SETTINGS.ai,
      manualModels: DEFAULT_SETTINGS.ai.manualModels.map((entry) => ({ ...entry })),
      gemini: { ...DEFAULT_SETTINGS.ai.gemini },
      openrouter: { ...DEFAULT_SETTINGS.ai.openrouter, models: [...DEFAULT_SETTINGS.ai.openrouter.models] },
      ollama: { ...DEFAULT_SETTINGS.ai.ollama },
      embeddings: { ...DEFAULT_SETTINGS.ai.embeddings },
    },
    aiBrain: { ...DEFAULT_SETTINGS.aiBrain },
    automation: { ...DEFAULT_SETTINGS.automation },
  };
}

export const DEFAULT_AUTOMATIONS: Automation[] = [
  {
    id: "dedupe",
    name: "Duplicate watch",
    description: "Re-checks overlapping notes after the index is rebuilt.",
    enabled: true,
  },
  {
    id: "relations",
    name: "Link opportunities",
    description: "Suggests links between strongly related notes.",
    enabled: true,
  },
  {
    id: "gaps",
    name: "Gap scan",
    description: "Finds stubs, missing notes and unresolved questions.",
    enabled: false,
  },
  {
    id: "organize",
    name: "Concept folders",
    description: "Groups notes that share a concept and proposes a folder with a concept note inside AI Brain.",
    enabled: false,
  },
  {
    id: "planner",
    name: "Planner sweep",
    description:
      "Reads everything outside AI Brain, proposes tags, folders, links and gaps, and has the model write a whole-vault plan inside AI Brain/Plans.",
    enabled: false,
  },
  {
    id: "stale",
    name: "Freshness scan",
    description: "Flags notes that cite old years or versions.",
    enabled: false,
  },
];

export function storageKey(accountKey: string): string {
  return `${STORAGE_PREFIX}${accountKey.trim().toLowerCase() || "local"}`;
}

export function emptyStore(): BrainStore {
  return {
    version: 1,
    sources: [],
    suggestions: [],
    versions: [],
    research: [],
    runs: [],
    activity: [],
    chat: [],
    automations: DEFAULT_AUTOMATIONS.map((automation) => ({ ...automation })),
    reviewed: {},
    settings: defaultSettings(),
  };
}

function arrayOf<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

export interface LoadedStore {
  store: BrainStore;
  recovered: boolean;
  error?: string;
}

/** Corrupt data never takes the app down: fall back to an empty workspace. */
export function decodeBrainStore(raw: string): LoadedStore {
  const empty = emptyStore();
  try {
    const parsed = JSON.parse(raw) as Partial<BrainStore> | null;
    if (!parsed || typeof parsed !== "object") return { store: empty, recovered: true, error: "Stored knowledge data was unreadable." };

    const settings = (parsed.settings ?? {}) as Partial<BrainSettings> & {
      ollama?: Partial<BrainSettings["ai"]["ollama"]>;
    };
    const aiInput = (settings.ai ?? {}) as Partial<BrainSettings["ai"]>;
    const ai: BrainSettings["ai"] = {
      ...DEFAULT_SETTINGS.ai,
      ...aiInput,
      manualModels: Array.isArray(aiInput.manualModels)
        ? aiInput.manualModels
            .filter(
              (entry): entry is { provider: "gemini" | "openrouter" | "ollama"; model: string } =>
                !!entry &&
                ["gemini", "openrouter", "ollama"].includes(entry.provider) &&
                typeof entry.model === "string" &&
                !!entry.model.trim() &&
                (entry.provider !== "openrouter" ||
                  entry.model.trim().endsWith(":free") ||
                  entry.model.trim() === "openrouter/free"),
            )
            .map((entry) => ({ provider: entry.provider, model: entry.model.trim() }))
            .filter(
              (entry, index, list) =>
                list.findIndex((item) => item.provider === entry.provider && item.model === entry.model) === index,
            )
            .slice(0, 16)
        : [],
      gemini: { ...DEFAULT_SETTINGS.ai.gemini, ...(aiInput.gemini ?? {}) },
      openrouter: {
        ...DEFAULT_SETTINGS.ai.openrouter,
        ...(aiInput.openrouter ?? {}),
        models:
          Array.isArray(aiInput.openrouter?.models) && aiInput.openrouter.models.length
            ? aiInput.openrouter.models.filter((model): model is string => typeof model === "string" && !!model.trim())
            : [...DEFAULT_SETTINGS.ai.openrouter.models],
      },
      ollama: {
        ...DEFAULT_SETTINGS.ai.ollama,
        ...(settings.ollama ?? {}),
        ...(aiInput.ollama ?? {}),
        enabled: !!(aiInput.ollama?.enabled ?? settings.ollama?.enabled),
      },
      embeddings: {
        ...DEFAULT_SETTINGS.ai.embeddings,
        ...(aiInput.embeddings ?? {}),
        enabled: aiInput.embeddings?.enabled === true,
        model:
          typeof aiInput.embeddings?.model === "string" && aiInput.embeddings.model.trim()
            ? aiInput.embeddings.model.trim().slice(0, 120)
            : DEFAULT_SETTINGS.ai.embeddings.model,
        dimensions: [768, 1536, 3072].includes(Number(aiInput.embeddings?.dimensions))
          ? Number(aiInput.embeddings?.dimensions)
          : DEFAULT_SETTINGS.ai.embeddings.dimensions,
      },
    };
    const savedBrain = (settings.aiBrain ?? {}) as Partial<BrainSettings["aiBrain"]>;
    const aiBrain: BrainSettings["aiBrain"] = {
      enabled: savedBrain.enabled !== false,
      rootFolder:
        typeof savedBrain.rootFolder === "string" && savedBrain.rootFolder.trim()
          ? savedBrain.rootFolder.trim().slice(0, 80)
          : DEFAULT_SETTINGS.aiBrain.rootFolder,
      reviewFolder:
        typeof savedBrain.reviewFolder === "string"
          ? savedBrain.reviewFolder.trim().slice(0, 80)
          : DEFAULT_SETTINGS.aiBrain.reviewFolder,
      maxIdeas: Number.isFinite(Number(savedBrain.maxIdeas))
        ? Math.max(1, Math.min(10, Math.round(Number(savedBrain.maxIdeas))))
        : DEFAULT_SETTINGS.aiBrain.maxIdeas,
    };
    const savedAutomation = (settings.automation ?? {}) as Partial<BrainSettings["automation"]>;
    const automation: BrainSettings["automation"] = {
      autoTriage: savedAutomation.autoTriage === true,
      autoResearch: savedAutomation.autoResearch === true,
      lastResearchAt:
        typeof savedAutomation.lastResearchAt === "number" && Number.isFinite(savedAutomation.lastResearchAt)
          ? savedAutomation.lastResearchAt
          : undefined,
      autoIdeas: savedAutomation.autoIdeas === true,
      lastIdeasAt:
        typeof savedAutomation.lastIdeasAt === "number" && Number.isFinite(savedAutomation.lastIdeasAt)
          ? savedAutomation.lastIdeasAt
          : undefined,
      lastIdeasDocId:
        typeof savedAutomation.lastIdeasDocId === "string" && savedAutomation.lastIdeasDocId.trim()
          ? savedAutomation.lastIdeasDocId
          : undefined,
      lastPlanAt:
        typeof savedAutomation.lastPlanAt === "number" && Number.isFinite(savedAutomation.lastPlanAt)
          ? savedAutomation.lastPlanAt
          : undefined,
      lastPlanDocId:
        typeof savedAutomation.lastPlanDocId === "string" && savedAutomation.lastPlanDocId.trim()
          ? savedAutomation.lastPlanDocId
          : undefined,
    };
    if (!ai.manualModels.length) {
      const provider = ai.manualProvider;
      const model =
        provider === "gemini"
          ? ai.gemini.model
          : provider === "openrouter"
            ? ai.openrouter.models[0] ?? ""
            : ai.ollama.model;
      if (model) ai.manualModels = [{ provider, model }];
    }
    const store: BrainStore = {
      version: 1,
      sources: arrayOf(parsed.sources),
      suggestions: arrayOf<Suggestion>(parsed.suggestions).filter((item) => item && item.id && item.docId),
      versions: arrayOf(parsed.versions),
      research: arrayOf(parsed.research),
      runs: arrayOf(parsed.runs),
      activity: arrayOf<ActivityEvent>(parsed.activity),
      chat: arrayOf(parsed.chat),
      automations: DEFAULT_AUTOMATIONS.map((defaultAutomation) => {
        const saved = arrayOf<Automation>(parsed.automations).find((item) => item.id === defaultAutomation.id);
        return saved ? { ...defaultAutomation, enabled: !!saved.enabled, lastRunAt: saved.lastRunAt } : { ...defaultAutomation };
      }),
      reviewed: (parsed.reviewed && typeof parsed.reviewed === "object" ? parsed.reviewed : {}) as Record<string, number>,
      settings: {
        excludeNoteIds: Array.isArray(settings.excludeNoteIds)
          ? settings.excludeNoteIds.filter((id): id is number => typeof id === "number")
          : [],
        redactSecrets: settings.redactSecrets !== false,
        ai,
        aiBrain,
        automation,
      },
    };
    return { store, recovered: false };
  } catch {
    return { store: empty, recovered: true, error: "Stored knowledge data could not be parsed." };
  }
}

/** Legacy localStorage reader, only used to migrate into the encrypted store. */
export function loadBrainStore(accountKey: string): LoadedStore {
  try {
    const raw = localStorage.getItem(storageKey(accountKey));
    if (!raw) return { store: emptyStore(), recovered: false };
    return decodeBrainStore(raw);
  } catch {
    return { store: emptyStore(), recovered: true, error: "Stored knowledge data could not be parsed." };
  }
}

export function clearLegacyBrainStore(accountKey: string): void {
  try {
    localStorage.removeItem(storageKey(accountKey));
  } catch {
    /* Local storage can be unavailable on a locked profile. */
  }
}

export function hasBrainStoreData(store: BrainStore): boolean {
  return (
    store.sources.length > 0 ||
    store.suggestions.length > 0 ||
    store.versions.length > 0 ||
    store.research.length > 0 ||
    store.runs.length > 0 ||
    store.activity.length > 0 ||
    store.chat.length > 0 ||
    store.settings.excludeNoteIds.length > 0
  );
}

export function encodeBrainStore(input: BrainStore): string {
  return JSON.stringify(compactStore(input));
}

export interface SaveResult {
  ok: boolean;
  error?: string;
  bytes: number;
}

export function compactStore(store: BrainStore): BrainStore {
  return {
    ...store,
    activity: store.activity.slice(0, MAX_ACTIVITY),
    suggestions: store.suggestions.slice(0, MAX_SUGGESTIONS),
    versions: store.versions.slice(0, MAX_VERSIONS),
    chat: store.chat.slice(-MAX_CHAT),
    runs: store.runs.slice(0, MAX_RUNS),
  };
}

export function saveBrainStore(accountKey: string, input: BrainStore): SaveResult {
  const store = compactStore(input);
  const serialized = JSON.stringify(store);
  try {
    localStorage.setItem(storageKey(accountKey), serialized);
    return { ok: true, bytes: serialized.length * 2 };
  } catch {
    return {
      ok: false,
      bytes: serialized.length * 2,
      error: "Local storage is full. Remove imported sources or clear resolved suggestions.",
    };
  }
}

export function withActivity(store: BrainStore, kind: ActivityKind, message: string, meta?: string): BrainStore {
  const event: ActivityEvent = { id: uid("act"), at: Date.now(), kind, message, meta };
  return { ...store, activity: [event, ...store.activity].slice(0, MAX_ACTIVITY) };
}

/** Merge a fresh agent pass with the stored decisions, never reviving dismissed items. */
export function mergeSuggestions(existing: Suggestion[], incoming: Suggestion[]): { merged: Suggestion[]; added: number } {
  const byFingerprint = new Map<string, Suggestion>();
  for (const item of existing) {
    const key = suggestionFingerprint(item);
    if (!byFingerprint.has(key)) byFingerprint.set(key, item);
  }
  const fresh: Suggestion[] = [];
  for (const item of incoming) {
    const key = suggestionFingerprint(item);
    if (byFingerprint.has(key)) continue;
    byFingerprint.set(key, item);
    fresh.push(item);
  }
  return {
    merged: [...fresh, ...existing].slice(0, MAX_SUGGESTIONS),
    added: fresh.length,
  };
}

export function estimateStoreBytes(store: BrainStore): number {
  try {
    return JSON.stringify(store).length * 2;
  } catch {
    return 0;
  }
}
