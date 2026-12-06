import React, { useCallback, useEffect, useRef, useState } from "react";
import type { Folder, Note } from "../../types/models";
import { useSecondBrain } from "../../second-brain/useSecondBrain";
import { timeAgo } from "../../second-brain/ids";
import "./SecondBrain.css";
import OverviewView from "./views/OverviewView";
import AssistantView from "./views/AssistantView";
import ReviewView from "./views/ReviewView";
import ResearchView from "./views/ResearchView";
import SourcesView from "./views/SourcesView";
import AgentsView from "./views/AgentsView";
import MapView from "./views/MapView";
import ActivityView from "./views/ActivityView";
import SettingsView from "./views/SettingsView";
import type { TabKey } from "./tab";

interface Props {
  notes: Note[];
  folders: Folder[];
  accountKey: string;
  onOpenNote: (noteId: number) => void;
  onApplyNoteEdit: (noteId: number, patch: { content?: string; tags?: string[] }) => Promise<boolean>;
  onCreateNote: (title: string, content: string, tags?: string[]) => Promise<number | null>;
  onMoveNote?: (noteId: number, folderId: number) => Promise<boolean>;
  getNoteText: (noteId: number) => Promise<string | null>;
  onFoldersChanged?: () => void | Promise<void>;
  onGoToNotes: () => void;
  onToast: (message: string, type?: "success" | "error") => void;
}

const TABS: { id: TabKey; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "assistant", label: "Assistant" },
  { id: "review", label: "Review" },
  { id: "research", label: "Research" },
  { id: "sources", label: "Sources" },
  { id: "agents", label: "Agents" },
  { id: "map", label: "Map" },
  { id: "activity", label: "Activity" },
];

export default function SecondBrain({
  notes,
  folders,
  accountKey,
  onOpenNote,
  onApplyNoteEdit,
  onCreateNote,
  onMoveNote,
  getNoteText,
  onFoldersChanged,
  onGoToNotes,
  onToast,
}: Props) {
  const brain = useSecondBrain({
    notes,
    folders,
    accountKey,
    onOpenNote,
    onApplyNoteEdit,
    onCreateNote,
    onMoveNote,
    getNoteText,
    onFoldersChanged,
    onToast,
  });
  const [tab, setTab] = useState<TabKey>("overview");
  const [assistantSeed, setAssistantSeed] = useState<string | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [tab]);

  const goAsk = useCallback((question?: string) => {
    if (question) setAssistantSeed(question);
    setTab("assistant");
  }, []);

  const openCount = brain.store.suggestions.filter((suggestion) => suggestion.status === "open").length;
  const researchCount = brain.store.research.filter(
    (task) => task.status === "queued" || task.status === "dispatched",
  ).length;
  const inboxCount = brain.store.sources.filter((source) => !source.processedAt).length;
  const percent =
    brain.progress && brain.progress.total > 0
      ? Math.round((brain.progress.done / brain.progress.total) * 100)
      : 0;

  const counts: Partial<Record<TabKey, number>> = {
    review: openCount,
    research: researchCount,
    sources: inboxCount,
  };

  const meta = brain.indexing
    ? `${brain.progress?.label ?? "Indexing"} · ${brain.progress?.done ?? 0}/${brain.progress?.total ?? 0}`
    : brain.index
      ? `${brain.index.docs.length} docs · ${brain.index.health.concepts} concepts · indexed ${timeAgo(brain.index.builtAt)}`
      : "Waiting for index";

  return (
    <div className="sb-root">
      <header className="sb-header">
        <div className="sb-title-row">
          <span className="sb-mark" aria-hidden="true">
            <svg width={22} height={22} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round">
              <path d="M9.5 2A2.5 2.5 0 0 1 12 4.5v15a2.5 2.5 0 0 1-4.96.44 2.5 2.5 0 0 1-2.96-3.08 3 3 0 0 1-.34-5.58 2.5 2.5 0 0 1 1.32-4.24 2.5 2.5 0 0 1 4.44-2.54Z" />
              <path d="M14.5 2A2.5 2.5 0 0 0 12 4.5v15a2.5 2.5 0 0 0 4.96.44 2.5 2.5 0 0 0 2.96-3.08 3 3 0 0 0 .34-5.58 2.5 2.5 0 0 0-1.32-4.24 2.5 2.5 0 0 0-4.44-2.54Z" />
              <circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" />
            </svg>
          </span>
          <div className="sb-title-text">
            <h1>Brain Graph IA</h1>
            <span className="sb-local-badge">Local-first</span>
          </div>
          <div className="sb-header-meta">
            <span className={brain.indexing ? "sb-meta-busy" : ""}>{meta}</span>
            <button
              type="button"
              className={`sb-icon-btn sb-gear${tab === "settings" ? " is-active" : ""}`}
              onClick={() => setTab("settings")}
              aria-label="Knowledge workspace settings"
              aria-pressed={tab === "settings"}
              title="Settings"
            >
              <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                <circle cx="12" cy="12" r="3" />
                <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H10a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
              </svg>
            </button>
          </div>
        </div>

        <nav className="sb-tabs" aria-label="Brain Graph IA sections">
          {TABS.map((item) => {
            const count = counts[item.id];
            return (
              <button
                type="button"
                key={item.id}
                className={`sb-tab${tab === item.id ? " is-active" : ""}`}
                onClick={() => setTab(item.id)}
                aria-current={tab === item.id ? "page" : undefined}
              >
                {item.label}
                {count !== undefined && count > 0 && <span className="sb-tab-count">{count}</span>}
              </button>
            );
          })}
        </nav>
        {brain.indexing && (
          <div className="sb-top-progress" aria-hidden="true">
            <div style={{ width: `${percent}%` }} />
          </div>
        )}
      </header>

      {(brain.recovered || brain.indexError || brain.storage.error) && (
        <div className={`sb-banner${brain.storage.error ? " sb-banner-warn" : ""}`}>
          <span>{brain.storage.error ?? brain.recovered ?? brain.indexError}</span>
          {brain.recovered && (
            <button type="button" className="sb-link-btn" onClick={brain.clearRecovered}>
              Dismiss
            </button>
          )}
        </div>
      )}

      <div className={`sb-body${tab === "assistant" ? " sb-body-flush" : ""}`} ref={bodyRef}>
        {tab === "overview" && (
          <OverviewView brain={brain} notes={notes} onGoToNotes={onGoToNotes} onGoToTab={setTab} onAsk={goAsk} />
        )}
        {tab === "assistant" && (
          <AssistantView
            brain={brain}
            seed={assistantSeed}
            onSeedConsumed={() => setAssistantSeed(null)}
            onGoToTab={setTab}
          />
        )}
        {tab === "review" && <ReviewView brain={brain} onGoToTab={setTab} />}
        {tab === "research" && <ResearchView brain={brain} onGoToTab={setTab} />}
        {tab === "sources" && <SourcesView brain={brain} />}
        {tab === "agents" && <AgentsView brain={brain} />}
        {tab === "map" && <MapView brain={brain} onAsk={goAsk} />}
        {tab === "activity" && <ActivityView brain={brain} />}
        {tab === "settings" && <SettingsView brain={brain} notes={notes} accountKey={accountKey} />}
      </div>
    </div>
  );
}
