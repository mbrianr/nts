/**
 * Orchestrates the local knowledge workspace: loads note bodies, builds the
 * index, runs agents, persists review decisions and answers grounded questions.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Folder, Note } from "../types/models";
import { agentById, AGENTS } from "./agents";
import {
  detectDuplicates,
  detectGaps,
  detectStale,
  suggestLinks,
} from "./detectors";
import { uid } from "./ids";
import { buildIndex } from "./indexer";
import {
  buildResearchUpdateContent,
  createResearchTask,
  noteDraftFromResult,
  taskFromSuggestion,
} from "./research";
import { answerLocally, askOllama, search, testOllama } from "./retrieval";
import {
  clearLegacyBrainStore,
  decodeBrainStore,
  emptyStore,
  encodeBrainStore,
  estimateStoreBytes,
  hasBrainStoreData,
  loadBrainStore,
  mergeSuggestions,
  saveBrainStore,
  withActivity,
} from "./store";
import { contentHash, fold, redactSecrets, truncate } from "./text";
import type {
  AgentId,
  BrainSettings,
  BrainSource,
  BrainStore,
  Citation,
  IndexProgress,
  KnowledgeDoc,
  KnowledgeIndex,
  NoteVersion,
  ResearchPriority,
  ResearchProposalMode,
  ResearchTask,
  Suggestion,
} from "./types";
import { getCachedContent, setCachedContent } from "../utils/contentCache";

const AUTOMATION_COOLDOWN_MS = 10 * 60_000;
const AUTOMATION_DETECTORS = {
  dedupe: detectDuplicates,
  relations: suggestLinks,
  gaps: detectGaps,
  stale: detectStale,
} as const;

export interface UseSecondBrainOptions {
  notes: Note[];
  folders: Folder[];
  accountKey: string;
  onOpenNote: (noteId: number) => void;
  onApplyNoteEdit: (noteId: number, patch: { content?: string; tags?: string[] }) => Promise<boolean>;
  onCreateNote: (title: string, content: string, tags?: string[]) => Promise<number | null>;
  /** Latest body of a note, used before appending a link so an edit is never applied to stale text. */
  getNoteText?: (noteId: number) => Promise<string | null>;
  onToast?: (message: string, type?: "success" | "error") => void;
}

export interface OllamaCheck {
  state: "idle" | "checking" | "ok" | "error";
  models: string[];
  error?: string;
  checkedAt?: number;
}

export interface StorageInfo {
  bytes: number;
  error?: string;
}

export interface ImportFile {
  name: string;
  text: string;
}

export interface SuggestionPreview {
  noteTitle: string;
  before: string;
  after: string;
  changed: boolean;
}

export interface SecondBrainApi {
  store: BrainStore;
  index: KnowledgeIndex | null;
  indexing: boolean;
  progress: IndexProgress | null;
  indexError: string | null;
  storage: StorageInfo;
  recovered: string | null;
  clearRecovered: () => void;
  runningAgent: AgentId | "all" | null;
  pendingChat: boolean;
  ollamaCheck: OllamaCheck;
  openNote: (docId: string) => void;
  rebuild: () => void;
  runAgent: (agentId: AgentId) => Promise<void>;
  runAllAgents: () => Promise<void>;
  acceptSuggestion: (suggestion: Suggestion, overrides?: { title?: string; body?: string }) => Promise<boolean>;
  previewSuggestion: (suggestion: Suggestion) => SuggestionPreview | null;
  dismissSuggestion: (suggestionId: string) => void;
  restoreSuggestion: (suggestionId: string) => void;
  createResearch: (input: {
    objective: string;
    questions: string[];
    context: string;
    originDocId?: string;
    originTitle?: string;
    priority?: ResearchPriority;
  }) => ResearchTask;
  updateResearch: (taskId: string, patch: Partial<Pick<ResearchTask, "status" | "result" | "priority">>) => void;
  draftFromResearch: (taskId: string) => Promise<boolean>;
  prepareResearchProposal: (taskId: string, mode: ResearchProposalMode) => Promise<boolean>;
  applyResearchProposal: (taskId: string) => Promise<boolean>;
  discardResearchProposal: (taskId: string) => void;
  importFiles: (files: ImportFile[]) => Promise<number>;
  importConversation: (input: { title: string; provider: string; content: string }) => Promise<boolean>;
  removeSource: (sourceId: string) => void;
  updateSettings: (patch: Partial<Omit<BrainSettings, "ollama">> & { ollama?: Partial<BrainSettings["ollama"]> }) => void;
  toggleNoteExclusion: (noteId: number) => void;
  toggleAutomation: (automationId: BrainStore["automations"][number]["id"]) => void;
  runAutomation: (automationId: BrainStore["automations"][number]["id"]) => Promise<void>;
  ask: (question: string, scope: "all" | "notes" | "sources") => Promise<void>;
  stopAsk: () => void;
  clearChat: () => void;
  checkOllama: () => Promise<void>;
  restoreVersion: (versionId: string) => Promise<boolean>;
  exportSnapshot: () => void;
  clearKnowledgeData: () => void;
  copyText: (text: string) => Promise<boolean>;
  noteExcluded: (noteId: number) => boolean;
}

export function useSecondBrain(options: UseSecondBrainOptions): SecondBrainApi {
  const { notes, folders, accountKey, onOpenNote, onApplyNoteEdit, onCreateNote, getNoteText, onToast } = options;

  const [store, setStore] = useState<BrainStore>(() => emptyStore());
  const [hydrated, setHydrated] = useState(false);
  const [recovered, setRecovered] = useState<string | null>(null);
  const [index, setIndex] = useState<KnowledgeIndex | null>(null);
  const [indexing, setIndexing] = useState(false);
  const [progress, setProgress] = useState<IndexProgress | null>(null);
  const [indexError, setIndexError] = useState<string | null>(null);
  const [storage, setStorage] = useState<StorageInfo>({ bytes: 0 });
  const [runningAgent, setRunningAgent] = useState<AgentId | "all" | null>(null);
  const [pendingChat, setPendingChat] = useState(false);
  const [ollamaCheck, setOllamaCheck] = useState<OllamaCheck>({ state: "idle", models: [] });
  const [rebuildNonce, setRebuildNonce] = useState(0);

  const storeRef = useRef(store);
  storeRef.current = store;
  const indexRef = useRef<KnowledgeIndex | null>(index);
  indexRef.current = index;
  const accountRef = useRef(accountKey);
  const buildTokenRef = useRef(0);
  const askControllerRef = useRef<AbortController | null>(null);
  const hydratedRef = useRef(false);
  const canPersistRef = useRef(false);
  const loadedAccountRef = useRef<string | null>(null);
  const loadTokenRef = useRef(0);
  const saveTokenRef = useRef(0);
  const noteTextCacheRef = useRef(new Map<number, { fingerprint: string; content: string }>());

  /* -- encrypted account store ------------------------------------------- */
  useEffect(() => {
    const token = ++loadTokenRef.current;
    let cancelled = false;
    accountRef.current = accountKey;
    hydratedRef.current = false;
    canPersistRef.current = false;
    loadedAccountRef.current = null;
    setHydrated(false);
    setStore(emptyStore());
    setIndex(null);
    setProgress(null);
    setIndexing(false);
    setIndexError(null);
    setRecovered(null);
    setStorage({ bytes: 0 });
    setOllamaCheck({ state: "idle", models: [] });

    const current = () => !cancelled && loadTokenRef.current === token;

    const finish = (nextStore: BrainStore, bytes: number, error: string | null, persist: boolean) => {
      if (!current()) return;
      setStore(nextStore);
      setStorage({ bytes, error: undefined });
      setRecovered(error);
      hydratedRef.current = true;
      canPersistRef.current = persist;
      loadedAccountRef.current = accountKey;
      setHydrated(true);
    };

    async function load() {
      const api = window.api;
      if (typeof api?.loadKnowledgeStore !== "function") {
        const legacy = loadBrainStore(accountKey);
        finish(
          legacy.store,
          estimateStoreBytes(legacy.store),
          legacy.error ? `${legacy.error} Starting with an empty knowledge store; your notes are untouched.` : null,
          true,
        );
        return;
      }

      const loaded = await api.loadKnowledgeStore(accountKey);
      if (!current()) return;
      if (!loaded?.ok) {
        finish(
          emptyStore(),
          0,
          `${loaded?.error ?? "The encrypted knowledge store could not be read."} It was left untouched; your notes are untouched.`,
          false,
        );
        return;
      }

      if (loaded.found && loaded.data) {
        const decoded = decodeBrainStore(loaded.data);
        if (decoded.recovered) {
          finish(
            emptyStore(),
            0,
            "The encrypted knowledge store is corrupt. It was preserved; no empty store will overwrite it. Clear it from Settings after exporting your notes.",
            false,
          );
          return;
        }
        clearLegacyBrainStore(accountKey);
        finish(decoded.store, loaded.bytes ?? estimateStoreBytes(decoded.store), null, true);
        return;
      }

      const legacy = loadBrainStore(accountKey);
      const hasData = hasBrainStoreData(legacy.store);
      finish(
        legacy.store,
        estimateStoreBytes(legacy.store),
        legacy.error
          ? `${legacy.error} Starting with an empty knowledge store; your notes are untouched.`
          : hasData
            ? "The knowledge workspace is being migrated from local browser storage to encrypted, account-scoped storage."
            : null,
        true,
      );
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [accountKey]);

  /* -- encrypted persistence --------------------------------------------- */
  useEffect(() => {
    if (!hydrated || !canPersistRef.current || loadedAccountRef.current !== accountKey) return;
    const token = ++saveTokenRef.current;
    const timer = window.setTimeout(async () => {
      const payload = encodeBrainStore(store);
      const api = window.api;
      if (typeof api?.saveKnowledgeStore !== "function") {
        const result = saveBrainStore(accountKey, store);
        if (saveTokenRef.current !== token || loadedAccountRef.current !== accountKey) return;
        setStorage({ bytes: result.bytes, error: result.error });
        return;
      }

      const result = await api.saveKnowledgeStore(accountKey, payload);
      if (saveTokenRef.current !== token || loadedAccountRef.current !== accountKey) return;
      setStorage({
        bytes: result.bytes ?? payload.length * 2,
        error: result.ok ? undefined : result.error,
      });
      if (result.ok) clearLegacyBrainStore(accountKey);
    }, 350);
    return () => {
      window.clearTimeout(timer);
      saveTokenRef.current += 1;
    };
  }, [store, accountKey, hydrated]);

  const noteSignature = useMemo(
    () =>
      notes
        .filter((note) => !note.deleted && (note.noteType || "text") === "text")
        .map(
          (note) =>
            `${note.id}:${note.name}:${Number(note.updatedAt) || 0}:${(note.tags || []).join(",")}:${note.folderId ?? ""}`,
        )
        .join("|"),
    [notes],
  );
  const folderKey = useMemo(
    () => folders.map((folder) => `${folder.id}:${folder.name}:${folder.parentId ?? ""}`).join("|"),
    [folders],
  );
  const sourceKey = useMemo(
    () => store.sources.map((source) => `${source.id}:${source.hash}`).join("|"),
    [store.sources],
  );
  const exclusionKey = useMemo(() => [...store.settings.excludeNoteIds].sort((a, b) => a - b).join(","), [
    store.settings.excludeNoteIds,
  ]);

  const folderPaths = useMemo(() => {
    const byId = new Map(folders.map((folder) => [folder.id, folder]));
    const memo = new Map<number, string>();
    const resolve = (id: number, seen: Set<number>): string => {
      const cached = memo.get(id);
      if (cached !== undefined) return cached;
      const folder = byId.get(id);
      if (!folder || seen.has(id)) return "";
      seen.add(id);
      const parent = folder.parentId != null ? resolve(folder.parentId, seen) : "";
      const path = parent ? `${parent}/${folder.name}` : folder.name;
      memo.set(id, path);
      return path;
    };
    folders.forEach((folder) => resolve(folder.id, new Set()));
    return memo;
  }, [folders]);

  /* -- index build -------------------------------------------------------- */
  useEffect(() => {
    if (!hydrated) return;
    const token = ++buildTokenRef.current;
    let cancelled = false;
    let buildWorker: Worker | null = null;
    let cancelBuild: (() => void) | null = null;
    const isCancelled = () => cancelled || buildTokenRef.current !== token;

    async function run() {
      const excluded = new Set(storeRef.current.settings.excludeNoteIds);
      const textNotes = notes
        .filter((note) => !note.deleted && (note.noteType || "text") === "text" && !excluded.has(note.id))
        .sort((a, b) => (a.name || "").localeCompare(b.name || "") || a.id - b.id);

      setIndexing(true);
      setIndexError(null);
      setProgress({ done: 0, total: textNotes.length, label: "Reading notes" });

      const loaded = new Map<number, string>();
      const noteCache = noteTextCacheRef.current;
      let cursor = 0;
      let done = 0;
      const worker = async () => {
        while (!isCancelled()) {
          const position = cursor++;
          if (position >= textNotes.length) return;
          const note = textNotes[position];
          const fingerprint =
            note.content !== undefined
              ? `hash:${contentHash(note.content)}`
              : `${Number(note.updatedAt) || 0}:${note.name}:${(note.tags || []).join(",")}`;
          const previous = noteCache.get(note.id);
          let content = note.content;
          if (content === undefined && previous?.fingerprint === fingerprint) {
            content = previous.content;
          }
          if (content === undefined) {
            const cached = getCachedContent(note.id, "text");
            if (cached !== null) {
              content = cached;
            } else {
              try {
                content = (await window.api.getNoteContent(note.id)) || "";
                setCachedContent(note.id, content, "text");
              } catch {
                content = "";
              }
            }
          }
          if (content !== undefined) noteCache.set(note.id, { fingerprint, content });
          loaded.set(note.id, content);
          done++;
          if (done % 10 === 0) {
            setProgress({ done, total: textNotes.length, label: "Reading notes" });
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(6, Math.max(1, textNotes.length)) }, worker));
      if (isCancelled()) return;

      const cacheLiveIds = new Set(textNotes.map((note) => note.id));
      for (const noteId of noteCache.keys()) {
        if (!cacheLiveIds.has(noteId)) noteCache.delete(noteId);
      }

      setProgress({ done: textNotes.length, total: textNotes.length, label: "Building index" });

      const docs = [
        ...textNotes
          .map((note) => {
            const text = loaded.get(note.id) ?? note.content ?? "";
            return {
              id: `note:${note.id}`,
              kind: "note" as const,
              title: (note.name || "Untitled").trim() || "Untitled",
              text,
              noteId: note.id,
              folder: note.folderId != null ? folderPaths.get(note.folderId) ?? "" : "",
              tags: note.tags ?? [],
              createdAt: note.createdAt,
              updatedAt: Number(note.updatedAt) || Date.now(),
              wordCount: text.trim().split(/\s+/).filter(Boolean).length,
            };
          })
          .filter((doc) => doc.text.trim().length > 0),
        ...storeRef.current.sources.map((source) => ({
          id: `source:${source.id}`,
          kind: "source" as const,
          title: source.title,
          text: source.content,
          sourceId: source.id,
          sourceKind: source.kind,
          origin: source.origin,
          folder: "",
          tags: ["source", source.kind, source.provider ?? ""].filter(Boolean),
          createdAt: source.capturedAt,
          updatedAt: source.capturedAt,
          wordCount: source.content.trim().split(/\s+/).filter(Boolean).length,
        })),
      ];

      await new Promise((resolve) => window.setTimeout(resolve, 20));
      if (isCancelled()) return;

      let buildError: string | null = null;
      const nextIndex = await new Promise<KnowledgeIndex | null>((resolve) => {
        let settled = false;
        const settle = (value: KnowledgeIndex | null) => {
          if (settled) return;
          settled = true;
          resolve(value);
        };
        cancelBuild = () => settle(null);

        const runFallback = () => {
          if (isCancelled()) {
            settle(null);
            return;
          }
          try {
            settle(
              buildIndex(docs, {
                isCancelled,
                onProgress: (value, total) => {
                  if (!isCancelled()) setProgress({ done: value, total, label: "Building index" });
                },
              }),
            );
          } catch (error) {
            console.error("Could not build the knowledge index", error);
            buildError = "The knowledge index could not be built. Your notes were not modified.";
            settle(null);
          }
        };

        try {
          buildWorker = new Worker("knowledge-worker.js");
          buildWorker.onmessage = (event: MessageEvent) => {
            if (isCancelled()) return;
            const data = event.data as
              | { type: "progress"; done: number; total: number }
              | { type: "done"; index: KnowledgeIndex }
              | { type: "error"; error?: string };
            if (data.type === "progress") {
              setProgress({ done: data.done, total: data.total, label: "Building index (worker)" });
              return;
            }
            if (data.type === "error") {
              buildWorker?.terminate();
              runFallback();
              return;
            }
            if (data.type === "done") settle(data.index);
          };
          buildWorker.onerror = () => {
            buildWorker?.terminate();
            runFallback();
          };
          buildWorker.postMessage({ docs });
        } catch {
          runFallback();
        }
      });

      if (!nextIndex || isCancelled()) {
        if (!isCancelled() && buildError) {
          setIndexError(buildError);
          setIndexing(false);
          setProgress(null);
        }
        return;
      }
      buildWorker?.terminate();

      setIndex(nextIndex);
      setIndexing(false);
      setProgress(null);

      // Privacy: chips that quote a note that is now deleted, excluded or empty
      // must not survive in persisted chat citations or snapshots.
      const liveNoteIds = new Set<number>();
      for (const doc of docs) {
        if (doc.kind === "note" && doc.noteId !== undefined) liveNoteIds.add(doc.noteId);
      }
      setStore((previous) => {
        let changed = false;
        const chat = previous.chat.map((message) => {
          if (!message.citations?.length) return message;
          const citations = message.citations.filter(
            (citation) => citation.noteId === undefined || liveNoteIds.has(citation.noteId),
          );
          if (citations.length === message.citations.length) return message;
          changed = true;
          return { ...message, citations };
        });
        const versions = previous.versions.filter((version) => liveNoteIds.has(version.noteId));
        if (versions.length !== previous.versions.length) changed = true;
        return changed ? { ...previous, chat, versions } : previous;
      });

      // Automatic scans only when explicitly enabled, and at most every 10 minutes.
      const now = Date.now();
      const runnable = storeRef.current.automations.filter(
        (automation) => automation.enabled && now - (automation.lastRunAt ?? 0) > AUTOMATION_COOLDOWN_MS,
      );
      if (runnable.length === 0) return;
      try {
        const produced = runnable.flatMap((automation) => AUTOMATION_DETECTORS[automation.id](nextIndex));
        if (isCancelled()) return;
        setStore((previous) => {
          const { merged, added } = mergeSuggestions(previous.suggestions, produced);
          let next: BrainStore = {
            ...previous,
            suggestions: merged,
            automations: previous.automations.map((automation) =>
              runnable.some((item) => item.id === automation.id) ? { ...automation, lastRunAt: now } : automation,
            ),
          };
          if (added > 0) {
            next = withActivity(
              next,
              "agent",
              `Automatic scan · ${added} new suggestion${added === 1 ? "" : "s"}`,
              runnable.map((automation) => automation.name).join(", "),
            );
          }
          return next;
        });
      } catch (error) {
        console.error("Automatic scan failed", error);
      }
    }

    void run();
    return () => {
      cancelled = true;
      buildWorker?.terminate();
      cancelBuild?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrated, noteSignature, folderKey, sourceKey, exclusionKey, rebuildNonce]);

  /* -- actions ------------------------------------------------------------ */
  const copyText = useCallback(async (text: string): Promise<boolean> => {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      try {
        const area = document.createElement("textarea");
        area.value = text;
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.appendChild(area);
        area.select();
        const ok = document.execCommand("copy");
        document.body.removeChild(area);
        return ok;
      } catch {
        return false;
      }
    }
  }, []);

  const rebuild = useCallback(() => setRebuildNonce((value) => value + 1), []);

  const openNote = useCallback(
    (docId: string) => {
      const noteId = indexRef.current?.byId.get(docId)?.noteId;
      if (noteId !== undefined) onOpenNote(noteId);
      else onToast?.("This item is an imported source, not a note.", "error");
    },
    [onOpenNote, onToast],
  );

  const markProcessedSources = useCallback((next: BrainStore): BrainStore => {
    const now = Date.now();
    return {
      ...next,
      sources: next.sources.map((source) => (source.processedAt ? source : { ...source, processedAt: now })),
    };
  }, []);

  const runAgent = useCallback(
    async (agentId: AgentId) => {
      const current = indexRef.current;
      if (!current) {
        onToast?.("Wait for the index to finish.", "error");
        return;
      }
      const definition = agentById(agentId);
      setRunningAgent(agentId);
      try {
        await new Promise((resolve) => window.setTimeout(resolve, 40));
        const produced = definition.detect(current);
        const startedAt = Date.now();
        setStore((previous) => {
          const { merged } = mergeSuggestions(previous.suggestions, produced);
          let next: BrainStore = {
            ...previous,
            suggestions: merged,
            runs: [
              {
                id: uid("run"),
                agent: agentId,
                startedAt,
                finishedAt: Date.now(),
                status: "ok" as const,
                summary: `${produced.length} suggestion${produced.length === 1 ? "" : "s"}`,
                produced: produced.length,
              },
              ...previous.runs,
            ].slice(0, 60),
          };
          if (agentId === "importer") next = markProcessedSources(next);
          return withActivity(next, "agent", `${definition.name} finished · ${produced.length} item${produced.length === 1 ? "" : "s"}`, definition.role);
        });
        onToast?.(`${definition.name}: ${produced.length} item${produced.length === 1 ? "" : "s"} ready for review`, "success");
      } catch (error) {
        const message = error instanceof Error ? error.message : "Unknown error";
        setStore((previous) =>
          withActivity(
            {
              ...previous,
              runs: [
                {
                  id: uid("run"),
                  agent: agentId,
                  startedAt: Date.now(),
                  finishedAt: Date.now(),
                  status: "error" as const,
                  summary: "Run failed",
                  produced: 0,
                  error: message,
                },
                ...previous.runs,
              ].slice(0, 60),
            },
            "agent",
            `${definition.name} failed · ${message}`,
            definition.role,
          ),
        );
        onToast?.(`${definition.name} failed: ${message}`, "error");
      } finally {
        setRunningAgent(null);
      }
    },
    [markProcessedSources, onToast],
  );

  const runAllAgents = useCallback(async () => {
    const current = indexRef.current;
    if (!current) {
      onToast?.("Wait for the index to finish.", "error");
      return;
    }
    setRunningAgent("all");
    try {
      await new Promise((resolve) => window.setTimeout(resolve, 40));
      const startedAt = Date.now();
      const runs: BrainStore["runs"] = [];
      const produced: Suggestion[] = [];
      for (const definition of AGENTS) {
        try {
          const items = definition.detect(current);
          produced.push(...items);
          runs.push({
            id: uid("run"),
            agent: definition.id,
            startedAt,
            finishedAt: Date.now(),
            status: "ok",
            summary: `${items.length} suggestion${items.length === 1 ? "" : "s"}`,
            produced: items.length,
          });
        } catch (error) {
          runs.push({
            id: uid("run"),
            agent: definition.id,
            startedAt,
            finishedAt: Date.now(),
            status: "error",
            summary: "Run failed",
            produced: 0,
            error: error instanceof Error ? error.message : "Unknown error",
          });
        }
      }
      setStore((previous) => {
        const { merged, added } = mergeSuggestions(previous.suggestions, produced);
        const next = withActivity(
          { ...previous, suggestions: merged, runs: [...runs, ...previous.runs].slice(0, 60) },
          "agent",
          `All agents finished · ${added} new suggestion${added === 1 ? "" : "s"}`,
          `${produced.length} items reviewed locally`,
        );
        return markProcessedSources(next);
      });
      onToast?.(`Agents finished · ${produced.length} items reviewed`, "success");
    } finally {
      setRunningAgent(null);
    }
  }, [markProcessedSources, onToast]);

  const setSuggestionStatus = useCallback((suggestionId: string, status: "accepted" | "dismissed" | "open") => {
    setStore((previous) => ({
      ...previous,
      suggestions: previous.suggestions.map((item) => (item.id === suggestionId ? { ...item, status } : item)),
    }));
  }, []);

  const acceptSuggestion = useCallback(
    async (suggestion: Suggestion, overrides?: { title?: string; body?: string }): Promise<boolean> => {
      const current = indexRef.current;
      if (!current) return false;
      const doc = current.byId.get(suggestion.docId);

      if (suggestion.kind === "gap") {
        const task = taskFromSuggestion(suggestion, current, "normal");
        setStore((previous) =>
          withActivity(
            {
              ...previous,
              research: [task, ...previous.research],
              suggestions: previous.suggestions.map((item) =>
                item.id === suggestion.id ? { ...item, status: "accepted" as const } : item,
              ),
            },
            "research",
            `Research brief created · ${truncate(task.objective, 90)}`,
            "Created from a gap suggestion",
          ),
        );
        onToast?.("Research brief added to the Research tab", "success");
        return true;
      }

      if (suggestion.kind === "synthesis" || suggestion.kind === "summary") {
        const title = overrides?.title?.trim() || suggestion.payload?.draftTitle || "Draft";
        const body = overrides?.body ?? suggestion.payload?.draftBody ?? "";
        if (!body.trim()) return false;
        const noteId = await onCreateNote(title, body, suggestion.payload?.tags ?? []);
        if (noteId === null) {
          onToast?.("Could not create the draft note.", "error");
          return false;
        }
        setStore((previous) =>
          withActivity(
            {
              ...previous,
              suggestions: previous.suggestions.map((item) =>
                item.id === suggestion.id ? { ...item, status: "accepted" as const } : item,
              ),
            },
            "suggestion",
            `Draft created · ${truncate(title, 90)}`,
            "Accepted a generated draft",
          ),
        );
        onToast?.("Draft note created", "success");
        return true;
      }

      if (suggestion.kind === "tag") {
        if (!doc || doc.noteId === undefined) {
          onToast?.("Tags can only be applied to notes.", "error");
          return false;
        }
        const nextTags = [...new Set([...doc.tags, ...(suggestion.payload?.tags ?? [])])];
        if (nextTags.length === doc.tags.length) {
          setSuggestionStatus(suggestion.id, "accepted");
          return true;
        }
        const applied = await onApplyNoteEdit(doc.noteId, { tags: nextTags });
        if (!applied) {
          onToast?.("Could not update the note tags.", "error");
          return false;
        }
        setStore((previous) =>
          withActivity(
            {
              ...previous,
              suggestions: previous.suggestions.map((item) =>
                item.id === suggestion.id ? { ...item, status: "accepted" as const } : item,
              ),
            },
            "edit",
            `Tags added to “${doc.title}” · ${(suggestion.payload?.tags ?? []).join(", ")}`,
            "Suggestion accepted",
          ),
        );
        onToast?.("Tags added", "success");
        return true;
      }

      if (suggestion.kind === "link") {
        const target =
          doc && doc.kind === "note"
            ? doc
            : suggestion.relatedDocId
              ? current.byId.get(suggestion.relatedDocId)
              : doc;
        if (!target || target.noteId === undefined) {
          onToast?.("Could not find the note to edit.", "error");
          return false;
        }
        const linkTo = suggestion.payload?.linkTo?.trim();
        if (!linkTo) return false;
        const fresh = getNoteText ? await getNoteText(target.noteId) : null;
        const base = fresh ?? target.text;
        const updated = insertLink(base, linkTo);
        if (updated === null) {
          setSuggestionStatus(suggestion.id, "accepted");
          onToast?.("The note already links to this item.", "success");
          return true;
        }
        const applied = await onApplyNoteEdit(target.noteId, { content: updated });
        if (!applied) {
          onToast?.("Could not update the note.", "error");
          return false;
        }
        const version: NoteVersion = {
          id: uid("ver"),
          noteId: target.noteId,
          noteTitle: target.title,
          content: base,
          at: Date.now(),
          reason: `Accepted link suggestion: ${linkTo}`,
        };
        setStore((previous) =>
          withActivity(
            {
              ...previous,
              versions: [version, ...previous.versions].slice(0, 80),
              suggestions: previous.suggestions.map((item) =>
                item.id === suggestion.id ? { ...item, status: "accepted" as const } : item,
              ),
            },
            "edit",
            `Link added to “${target.title}” · ${linkTo}`,
            "A snapshot was saved before the edit",
          ),
        );
        onToast?.("Link added · snapshot saved", "success");
        return true;
      }

      // Informational findings have no automatic edit: accepting acknowledges them.
      setStore((previous) =>
        withActivity(
          {
            ...previous,
            suggestions: previous.suggestions.map((item) =>
              item.id === suggestion.id ? { ...item, status: "accepted" as const } : item,
            ),
          },
          "suggestion",
          `Acknowledged · ${truncate(suggestion.title, 100)}`,
          "No note content was changed",
        ),
      );
      return true;
    },
    [getNoteText, onApplyNoteEdit, onCreateNote, onToast, setSuggestionStatus],
  );

  const previewSuggestion = useCallback((suggestion: Suggestion): SuggestionPreview | null => {
    const current = indexRef.current;
    if (!current) return null;
    if (suggestion.kind === "link") {
      const doc = current.byId.get(suggestion.docId);
      const target =
        doc && doc.kind === "note"
          ? doc
          : suggestion.relatedDocId
            ? current.byId.get(suggestion.relatedDocId)
            : doc;
      if (!target) return null;
      const after = insertLink(target.text, suggestion.payload?.linkTo ?? "");
      return {
        noteTitle: target.title,
        before: target.text,
        after: after ?? target.text,
        changed: after !== null,
      };
    }
    if (suggestion.kind === "tag") {
      const doc = current.byId.get(suggestion.docId);
      if (!doc) return null;
      const merged = [...new Set([...doc.tags, ...(suggestion.payload?.tags ?? [])])];
      return {
        noteTitle: doc.title,
        before: doc.tags.length ? doc.tags.map((tag) => `#${tag}`).join("  ") : "No tags",
        after: merged.map((tag) => `#${tag}`).join("  "),
        changed: merged.length !== doc.tags.length,
      };
    }
    return null;
  }, []);

  const dismissSuggestion = useCallback((suggestionId: string) => {
    setStore((previous) => {
      const suggestion = previous.suggestions.find((item) => item.id === suggestionId);
      if (!suggestion) return previous;
      return withActivity(
        {
          ...previous,
          suggestions: previous.suggestions.map((item) =>
            item.id === suggestionId ? { ...item, status: "dismissed" as const } : item,
          ),
        },
        "suggestion",
        `Dismissed · ${truncate(suggestion.title, 100)}`,
      );
    });
  }, []);

  const restoreSuggestion = useCallback((suggestionId: string) => {
    setSuggestionStatus(suggestionId, "open");
  }, [setSuggestionStatus]);

  const createResearch = useCallback(
    (input: {
      objective: string;
      questions: string[];
      context: string;
      originDocId?: string;
      originTitle?: string;
      priority?: ResearchPriority;
    }): ResearchTask => {
      const settings = storeRef.current.settings;
      const context = settings.redactSecrets ? redactSecrets(input.context).text : input.context;
      const task = createResearchTask({ ...input, context });
      setStore((previous) =>
        withActivity(
          { ...previous, research: [task, ...previous.research] },
          "research",
          `Research brief created · ${truncate(task.objective, 100)}`,
        ),
      );
      return task;
    },
    [],
  );

  const updateResearch = useCallback(
    (taskId: string, patch: Partial<Pick<ResearchTask, "status" | "result" | "priority">>) => {
      setStore((previous) => ({
        ...previous,
        research: previous.research.map((task) =>
          task.id === taskId ? { ...task, ...patch, updatedAt: Date.now() } : task,
        ),
      }));
    },
    [],
  );

  const prepareResearchProposal = useCallback(
    async (taskId: string, mode: ResearchProposalMode): Promise<boolean> => {
      const task = storeRef.current.research.find((item) => item.id === taskId);
      if (!task?.result?.trim()) {
        onToast?.("Paste the research result first.", "error");
        return false;
      }
      const current = indexRef.current;
      const doc = researchOrigin(task, current);
      if (!doc || doc.noteId === undefined) {
        onToast?.("Attach an origin note before preparing an update.", "error");
        return false;
      }

      const fresh = getNoteText ? await getNoteText(doc.noteId) : null;
      const before = fresh ?? doc.text;
      if (before.length > 120_000) {
        onToast?.("That note is too large to review as a diff.", "error");
        return false;
      }
      const after = buildResearchUpdateContent(before, task.result, mode, task);
      if (after === before) {
        onToast?.("There is nothing new to apply.", "error");
        return false;
      }

      setStore((previous) =>
        withActivity(
          {
            ...previous,
            research: previous.research.map((item) =>
              item.id === taskId
                ? {
                    ...item,
                    updatedAt: Date.now(),
                    proposal: {
                      noteId: doc.noteId as number,
                      noteTitle: doc.title,
                      mode,
                      before,
                      after,
                      baseHash: contentHash(before),
                      createdAt: Date.now(),
                    },
                  }
                : item,
            ),
          },
          "research",
          `Research update prepared · ${truncate(task.objective, 90)}`,
          "Diff ready for review; the note was not changed",
        ),
      );
      onToast?.("Research update ready for review", "success");
      return true;
    },
    [getNoteText, onToast],
  );

  const applyResearchProposal = useCallback(
    async (taskId: string): Promise<boolean> => {
      const task = storeRef.current.research.find((item) => item.id === taskId);
      const proposal = task?.proposal;
      if (!task || !proposal) {
        onToast?.("Prepare the research diff first.", "error");
        return false;
      }
      if (proposal.appliedAt) return true;

      const fresh = getNoteText ? await getNoteText(proposal.noteId) : null;
      if (fresh === null) {
        onToast?.("Could not read the note before applying the update.", "error");
        return false;
      }
      if (contentHash(fresh) !== proposal.baseHash) {
        onToast?.("The note changed since the diff was prepared. Prepare the update again.", "error");
        return false;
      }

      const applied = await onApplyNoteEdit(proposal.noteId, { content: proposal.after });
      if (!applied) {
        onToast?.("Could not apply the research update.", "error");
        return false;
      }

      const version: NoteVersion = {
        id: uid("ver"),
        noteId: proposal.noteId,
        noteTitle: proposal.noteTitle,
        content: fresh,
        at: Date.now(),
        reason: `Applied research update: ${truncate(task.objective, 80)}`,
      };
      setStore((previous) =>
        withActivity(
          {
            ...previous,
            versions: [version, ...previous.versions].slice(0, 80),
            research: previous.research.map((item) =>
              item.id === taskId
                ? {
                    ...item,
                    status: "completed" as const,
                    updatedAt: Date.now(),
                    proposal: { ...proposal, appliedAt: Date.now() },
                  }
                : item,
            ),
          },
          "research",
          `Research update applied · ${truncate(task.objective, 90)}`,
          "A snapshot of the previous body was saved",
        ),
      );
      onToast?.("Research update applied · snapshot saved", "success");
      return true;
    },
    [getNoteText, onApplyNoteEdit, onToast],
  );

  const discardResearchProposal = useCallback(
    (taskId: string) => {
      const task = storeRef.current.research.find((item) => item.id === taskId);
      if (!task?.proposal || task.proposal.appliedAt) return;
      setStore((previous) =>
        withActivity(
          {
            ...previous,
            research: previous.research.map((item) =>
              item.id === taskId ? { ...item, updatedAt: Date.now(), proposal: undefined } : item,
            ),
          },
          "research",
          `Research update discarded · ${truncate(task.objective, 90)}`,
          "The note was not changed",
        ),
      );
      onToast?.("Research update discarded", "success");
    },
    [onToast],
  );

  const draftFromResearch = useCallback(
    async (taskId: string): Promise<boolean> => {
      const task = storeRef.current.research.find((item) => item.id === taskId);
      if (!task || !task.result?.trim()) {
        onToast?.("Paste the research result first.", "error");
        return false;
      }
      const draft = noteDraftFromResult(task, task.result);
      const settings = storeRef.current.settings;
      const body = settings.redactSecrets ? redactSecrets(draft).text : draft;
      const noteId = await onCreateNote(`Research — ${task.objective}`, body);
      if (noteId === null) {
        onToast?.("Could not create the research note.", "error");
        return false;
      }
      setStore((previous) =>
        withActivity(
          { ...previous, research: previous.research.map((item) => (item.id === taskId ? { ...item, status: "completed" as const } : item)) },
          "research",
          `Research draft created · ${truncate(task.objective, 100)}`,
          "Result stored as a draft note, not merged automatically",
        ),
      );
      onToast?.("Draft note created from the result", "success");
      return true;
    },
    [onCreateNote, onToast],
  );

  const importFiles = useCallback(
    async (files: ImportFile[]): Promise<number> => {
      const settings = storeRef.current.settings;
      const existing = new Set(storeRef.current.sources.map((source) => source.hash));
      const incoming: BrainSource[] = [];
      for (const file of files) {
        if (!file.text.trim()) continue;
        if (file.text.length > 400_000) {
          onToast?.(`“${file.name}” is too large (max ~400k characters).`, "error");
          continue;
        }
        const redaction = settings.redactSecrets ? redactSecrets(file.text) : { text: file.text, count: 0 };
        const hash = contentHash(redaction.text);
        if (existing.has(hash)) continue;
        existing.add(hash);
        const title = file.name.replace(/\.[^.]+$/, "") || file.name;
        incoming.push({
          id: uid("src"),
          kind: "document",
          title,
          origin: file.name,
          content: redaction.text,
          capturedAt: Date.now(),
          hash,
          redactions: redaction.count,
          fileType: file.name.split(".").pop()?.toLowerCase(),
        });
      }
      if (!incoming.length) {
        onToast?.("Nothing new to import.", "error");
        return 0;
      }
      setStore((previous) =>
        withActivity(
          { ...previous, sources: [...incoming, ...previous.sources] },
          "import",
          `Imported ${incoming.length} source${incoming.length === 1 ? "" : "s"}`,
          incoming.map((source) => source.title).slice(0, 4).join(", "),
        ),
      );
      onToast?.(`Imported ${incoming.length} source${incoming.length === 1 ? "" : "s"}`, "success");
      return incoming.length;
    },
    [onToast],
  );

  const importConversation = useCallback(
    async (input: { title: string; provider: string; content: string }): Promise<boolean> => {
      if (!input.content.trim() || !input.title.trim()) {
        onToast?.("Give the conversation a title and paste its content.", "error");
        return false;
      }
      if (input.content.length > 400_000) {
        onToast?.("That conversation is too large to import at once.", "error");
        return false;
      }
      const settings = storeRef.current.settings;
      const redaction = settings.redactSecrets ? redactSecrets(input.content) : { text: input.content, count: 0 };
      const hash = contentHash(redaction.text);
      if (storeRef.current.sources.some((source) => source.hash === hash)) {
        onToast?.("That conversation is already imported.", "error");
        return false;
      }
      const source: BrainSource = {
        id: uid("src"),
        kind: "conversation",
        title: input.title.trim(),
        origin: `${input.provider || "Conversation"} · pasted ${new Date().toLocaleDateString()}`,
        provider: input.provider || "Manual",
        content: redaction.text,
        capturedAt: Date.now(),
        hash,
        redactions: redaction.count,
      };
      setStore((previous) =>
        withActivity(
          { ...previous, sources: [source, ...previous.sources] },
          "import",
          `Imported conversation · ${truncate(source.title, 90)}`,
          source.redactions ? `${source.redactions} secret-like strings redacted` : undefined,
        ),
      );
      onToast?.("Conversation imported", "success");
      return true;
    },
    [onToast],
  );

  const removeSource = useCallback((sourceId: string) => {
    setStore((previous) => {
      const source = previous.sources.find((item) => item.id === sourceId);
      const docId = `source:${sourceId}`;
      const next: BrainStore = {
        ...previous,
        sources: previous.sources.filter((item) => item.id !== sourceId),
        suggestions: previous.suggestions.filter(
          (item) => item.docId !== docId && item.relatedDocId !== docId,
        ),
        chat: previous.chat.map((message) =>
          message.citations
            ? { ...message, citations: message.citations.filter((citation) => citation.docId !== docId) }
            : message,
        ),
        research: previous.research.map((task) =>
          task.originDocId === docId ? { ...task, originDocId: undefined, originTitle: undefined } : task,
        ),
      };
      return withActivity(next, "import", `Removed source · ${source?.title ?? sourceId}`, "Content and citations were deleted");
    });
  }, []);

  const updateSettings = useCallback(
    (patch: Partial<Omit<BrainSettings, "ollama">> & { ollama?: Partial<BrainSettings["ollama"]> }) => {
      setStore((previous) => {
        const next: BrainStore = {
          ...previous,
          settings: {
            ...previous.settings,
            ...patch,
            ollama: { ...previous.settings.ollama, ...(patch.ollama ?? {}) },
          },
        };
        const policyChange =
          patch.excludeNoteIds !== undefined ||
          patch.redactSecrets !== undefined ||
          patch.ollama?.enabled !== undefined;
        if (!policyChange) return next;
        return withActivity(next, "settings", "Knowledge settings updated", "Policy change");
      });
    },
    [],
  );

  const toggleNoteExclusion = useCallback((noteId: number) => {
    setStore((previous) => {
      const excluded = previous.settings.excludeNoteIds.includes(noteId);
      return withActivity(
        {
          ...previous,
          settings: {
            ...previous.settings,
            excludeNoteIds: excluded
              ? previous.settings.excludeNoteIds.filter((id) => id !== noteId)
              : [...previous.settings.excludeNoteIds, noteId],
          },
        },
        "settings",
        excluded ? "Note included in the knowledge base" : "Note excluded from the knowledge base",
        `Note #${noteId}`,
      );
    });
  }, []);

  const toggleAutomation = useCallback((automationId: BrainStore["automations"][number]["id"]) => {
    setStore((previous) => ({
      ...previous,
      automations: previous.automations.map((automation) =>
        automation.id === automationId ? { ...automation, enabled: !automation.enabled } : automation,
      ),
    }));
  }, []);

  const runAutomation = useCallback(
    async (automationId: BrainStore["automations"][number]["id"]) => {
      const current = indexRef.current;
      if (!current) {
        onToast?.("Wait for the index to finish.", "error");
        return;
      }
      setRunningAgent("all");
      try {
        await new Promise((resolve) => window.setTimeout(resolve, 40));
        const produced = AUTOMATION_DETECTORS[automationId](current);
        setStore((previous) => {
          const { merged } = mergeSuggestions(previous.suggestions, produced);
          const automation = previous.automations.find((item) => item.id === automationId);
          const next = withActivity(
            {
              ...previous,
              suggestions: merged,
              automations: previous.automations.map((item) =>
                item.id === automationId ? { ...item, lastRunAt: Date.now() } : item,
              ),
            },
            "agent",
            `${automation?.name ?? "Automation"} ran · ${produced.length} item${produced.length === 1 ? "" : "s"}`,
          );
          return next;
        });
        onToast?.(`${produced.length} item${produced.length === 1 ? "" : "s"} reviewed`, "success");
      } catch (error) {
        onToast?.(error instanceof Error ? error.message : "The automation could not run.", "error");
      } finally {
        setRunningAgent(null);
      }
    },
    [onToast],
  );

  const ask = useCallback(
    async (question: string, scope: "all" | "notes" | "sources") => {
      const current = indexRef.current;
      if (!current) {
        onToast?.("Wait for the index to finish.", "error");
        return;
      }
      const text = question.trim();
      if (!text) return;
      const settings = storeRef.current.settings;
      const hits = search(current, text, { scope, excludeNoteIds: settings.excludeNoteIds });
      const userMessage = { id: uid("msg"), role: "user" as const, text, at: Date.now() };
      setStore((previous) => ({ ...previous, chat: [...previous.chat, userMessage].slice(-200) }));
      setPendingChat(true);

      const controller = new AbortController();
      askControllerRef.current = controller;
      const local = answerLocally(text, hits);
      let answer = local.text;
      let provider: "local" | "ollama" = "local";
      let error: string | undefined;

      // Never ask a model to answer with zero sources: it would be ungrounded
      // and could invent an answer the notes do not support.
      if (settings.ollama.enabled && hits.length > 0) {
        try {
          answer = await askOllama(settings, text, hits, controller.signal);
          provider = "ollama";
        } catch (caught) {
          if (controller.signal.aborted) {
            setPendingChat(false);
            askControllerRef.current = null;
            return;
          }
          error = caught instanceof Error ? caught.message : "Ollama did not answer.";
          answer = local.text;
        }
      }

      if (controller.signal.aborted) {
        setPendingChat(false);
        askControllerRef.current = null;
        return;
      }

      const citations: Citation[] = hits.slice(0, provider === "ollama" ? 5 : 4).map((hit) => ({
        docId: hit.doc.id,
        title: hit.doc.title,
        excerpt: hit.snippet,
        score: hit.score,
        noteId: hit.doc.noteId,
      }));

      setStore((previous) =>
        withActivity(
          {
            ...previous,
            chat: [
              ...previous.chat,
              {
                id: uid("msg"),
                role: "assistant" as const,
                text: answer,
                at: Date.now(),
                citations,
                provider,
                error,
              },
            ].slice(-200),
          },
          "chat",
          `Asked the knowledge base · ${truncate(text, 90)}`,
          provider === "ollama" ? `Ollama · ${settings.ollama.model}` : "Local retrieval",
        ),
      );
      setPendingChat(false);
      askControllerRef.current = null;
    },
    [onToast],
  );

  const stopAsk = useCallback(() => {
    askControllerRef.current?.abort();
    askControllerRef.current = null;
    setPendingChat(false);
  }, []);

  const clearChat = useCallback(() => {
    askControllerRef.current?.abort();
    setPendingChat(false);
    setStore((previous) => withActivity({ ...previous, chat: [] }, "chat", "Assistant history cleared"));
  }, []);

  const checkOllama = useCallback(async () => {
    setOllamaCheck((previous) => ({ ...previous, state: "checking", error: undefined }));
    const result = await testOllama(storeRef.current.settings);
    setOllamaCheck({
      state: result.ok ? "ok" : "error",
      models: result.models,
      error: result.error,
      checkedAt: Date.now(),
    });
  }, []);

  const restoreVersion = useCallback(
    async (versionId: string): Promise<boolean> => {
      const version = storeRef.current.versions.find((item) => item.id === versionId);
      if (!version) return false;
      const fresh = getNoteText ? await getNoteText(version.noteId) : null;
      const currentText = fresh ?? indexRef.current?.byId.get(`note:${version.noteId}`)?.text ?? "";
      const applied = await onApplyNoteEdit(version.noteId, { content: version.content });
      if (!applied) {
        onToast?.("Could not restore that version.", "error");
        return false;
      }
      const safety: NoteVersion | null =
        currentText.trim() && currentText !== version.content
          ? {
              id: uid("ver"),
              noteId: version.noteId,
              noteTitle: version.noteTitle,
              content: currentText,
              at: Date.now(),
              reason: `Before restoring the snapshot from ${new Date(version.at).toLocaleString()}`,
            }
          : null;
      setStore((previous) =>
        withActivity(
          {
            ...previous,
            versions: safety ? [safety, ...previous.versions].slice(0, 80) : previous.versions,
          },
          "edit",
          `Restored “${version.noteTitle}” to ${new Date(version.at).toLocaleString()}`,
          safety ? "The previous body was snapshotted first" : version.reason,
        ),
      );
      onToast?.("Version restored", "success");
      return true;
    },
    [getNoteText, onApplyNoteEdit, onToast],
  );

  const exportSnapshot = useCallback(() => {
    const current = indexRef.current;
    const snapshot = {
      app: "NTS Brain Graph IA",
      exportedAt: new Date().toISOString(),
      account: accountKey,
      stats: current?.health ?? null,
      settings: storeRef.current.settings,
      sources: storeRef.current.sources.map((source) => ({
        ...source,
        content: truncate(source.content, 2000),
      })),
      suggestions: storeRef.current.suggestions,
      research: storeRef.current.research,
      versions: storeRef.current.versions.map((version) => ({ ...version, content: truncate(version.content, 2000) })),
      activity: storeRef.current.activity,
      concepts: current ? [...current.concepts.values()].map((concept) => ({
        label: concept.label,
        kind: concept.kind,
        docs: concept.docIds.length,
      })) : [],
    };
    try {
      const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `nts-brain-ia-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(url);
      onToast?.("Knowledge snapshot exported", "success");
    } catch {
      onToast?.("Could not export the snapshot.", "error");
    }
  }, [accountKey, onToast]);

  const clearKnowledgeData = useCallback(() => {
    // Cancel an in-flight answer so it cannot repopulate the cleared chat.
    askControllerRef.current?.abort();
    setPendingChat(false);
    setStore((previous) => {
      const next = emptyStore();
      return withActivity(
        {
          ...next,
          settings: previous.settings,
          automations: previous.automations,
        },
        "settings",
        "Imported sources, review history and AI data cleared",
        "Notes were not modified",
      );
    });
    setIndex(null);
    setRecovered(null);
    // Sources may already be empty, so nothing else would retrigger the build.
    setRebuildNonce((value) => value + 1);
  }, []);

  const noteExcluded = useCallback(
    (noteId: number) => store.settings.excludeNoteIds.includes(noteId),
    [store.settings.excludeNoteIds],
  );

  return {
    store,
    index,
    indexing,
    progress,
    indexError,
    storage,
    recovered,
    clearRecovered: () => setRecovered(null),
    runningAgent,
    pendingChat,
    ollamaCheck,
    openNote,
    rebuild,
    runAgent,
    runAllAgents,
    acceptSuggestion,
    previewSuggestion,
    dismissSuggestion,
    restoreSuggestion,
    createResearch,
    updateResearch,
    draftFromResearch,
    prepareResearchProposal,
    applyResearchProposal,
    discardResearchProposal,
    importFiles,
    importConversation,
    removeSource,
    updateSettings,
    toggleNoteExclusion,
    toggleAutomation,
    runAutomation,
    ask,
    stopAsk,
    clearChat,
    checkOllama,
    restoreVersion,
    exportSnapshot,
    clearKnowledgeData,
    copyText,
    noteExcluded,
  };
}

function researchOrigin(task: ResearchTask, index: KnowledgeIndex | null): KnowledgeDoc | null {
  if (!index) return null;
  if (task.originDocId) {
    const doc = index.byId.get(task.originDocId);
    if (doc?.noteId !== undefined) return doc;
  }
  const title = task.originTitle?.trim();
  if (!title) return null;
  const key = fold(title);
  return (
    index.docs.find(
      (doc) => doc.kind === "note" && doc.noteId !== undefined && fold(doc.title.trim()) === key,
    ) ?? null
  );
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Adds a link to the note without touching the rest of the body. Returns null
 * when the target is already linked, so an accept is still recorded safely.
 */
function insertLink(content: string, linkTo: string): string | null {
  const trimmed = content.replace(/\s+$/, "");
  if (linkTo.startsWith("Source: ")) {
    const label = linkTo.slice("Source: ".length).trim();
    if (!label) return null;
    const already = new RegExp(`^-\\s*Source:\\s*${escapeRegExp(label)}\\s*$`, "im").test(trimmed);
    if (already) return null;
    const hasSection = /^##\s+Sources\s*$/im.test(trimmed);
    return `${trimmed}${hasSection ? "" : "\n\n## Sources\n"}\n- Source: ${label}\n`;
  }
  const target = linkTo.replace(/^\[\[|\]\]$/g, "").trim();
  if (!target) return null;
  const escaped = escapeRegExp(target);
  const plainMention = /\s/.test(target) ? "" : `|(?<![\\w.])@${escaped}(?![\\w-])`;
  const already = new RegExp(
    `\\[\\[${escaped}(?:\\||\\]\\])|(?<![\\w.])@"${escaped}"${plainMention}`,
    "i",
  ).test(trimmed);
  if (already) return null;
  const hasSection = /^##\s+Related\s*$/im.test(trimmed);
  return `${trimmed}${hasSection ? "" : "\n\n## Related\n"}\n- [[${target}]]\n`;
}
