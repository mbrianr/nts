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
  ollama: {
    enabled: false,
    url: "http://127.0.0.1:11434",
    model: "llama3.2",
  },
};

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
    settings: { ...DEFAULT_SETTINGS, ollama: { ...DEFAULT_SETTINGS.ollama } },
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

    const settings = (parsed.settings ?? {}) as Partial<BrainSettings>;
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
        ...DEFAULT_SETTINGS,
        ...settings,
        excludeNoteIds: Array.isArray(settings.excludeNoteIds)
          ? settings.excludeNoteIds.filter((id): id is number => typeof id === "number")
          : [],
        ollama: {
          ...DEFAULT_SETTINGS.ollama,
          ...(settings.ollama ?? {}),
          enabled: !!settings.ollama?.enabled,
        },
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
    store.settings.excludeNoteIds.length > 0 ||
    store.settings.ollama.enabled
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
