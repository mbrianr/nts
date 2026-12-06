import React, { useMemo } from "react";
import type { Note } from "../../../types/models";
import type { SecondBrainApi } from "../../../second-brain/useSecondBrain";
import type { SuggestionKind } from "../../../second-brain/types";
import { timeAgo } from "../../../second-brain/ids";
import { KIND_LABEL, Badge, EmptyState, Meter, Panel, Stat } from "../shared";
import type { TabKey } from "../tab";

interface Props {
  brain: SecondBrainApi;
  notes: Note[];
  onGoToNotes: () => void;
  onGoToTab: (tab: TabKey) => void;
  onAsk: (question?: string) => void;
}

const SIGNALS: { kind: SuggestionKind; label: string }[] = [
  { kind: "gap", label: "Gaps & questions" },
  { kind: "folder", label: "Folder moves" },
  { kind: "duplicate", label: "Likely duplicates" },
  { kind: "contradiction", label: "Possible contradictions" },
  { kind: "stale", label: "Possibly outdated" },
];

function confidenceLabel(value: number): string {
  if (value >= 0.65) return "High";
  if (value >= 0.45) return "Medium";
  return "Low";
}

export default function OverviewView({ brain, notes, onGoToNotes, onGoToTab, onAsk }: Props) {
  const index = brain.index;
  const open = useMemo(
    () => brain.store.suggestions.filter((suggestion) => suggestion.status === "open"),
    [brain.store.suggestions],
  );
  const counts = useMemo(() => {
    const map = new Map<SuggestionKind, number>();
    for (const suggestion of open) map.set(suggestion.kind, (map.get(suggestion.kind) ?? 0) + 1);
    return map;
  }, [open]);

  const topSuggestions = useMemo(
    () => [...open].sort((a, b) => b.confidence - a.confidence || b.createdAt - a.createdAt).slice(0, 4),
    [open],
  );
  const activeResearch = brain.store.research.filter(
    (task) => task.status === "queued" || task.status === "dispatched",
  );
  const lastAnswer = [...brain.store.chat].reverse().find((message) => message.role === "assistant");
  const percent =
    brain.progress && brain.progress.total > 0
      ? Math.round((brain.progress.done / brain.progress.total) * 100)
      : 0;

  if (brain.indexing && !index) {
    return (
      <div className="sb-page">
        <div className="sb-index-banner">
          <div className="sb-index-row">
            <span className="sb-spinner" aria-hidden="true" />
            <strong>{brain.progress?.label ?? "Reading notes"}…</strong>
            <span>
              {brain.progress?.done ?? 0} / {brain.progress?.total ?? 0}
            </span>
          </div>
          <div className="sb-index-track">
            <div style={{ width: `${percent}%` }} />
          </div>
          <p>Notes stay on this computer. The first index is the slowest; later builds reuse cached note bodies.</p>
        </div>
        <div className="sb-skeleton-grid">
          {Array.from({ length: 4 }).map((_, indexValue) => (
            <div className="sb-skeleton" key={indexValue} />
          ))}
        </div>
      </div>
    );
  }

  if (!index || index.docs.length === 0) {
    return (
      <div className="sb-page">
        <EmptyState
          title="Nothing to map yet"
          body={
            notes.filter((note) => !note.deleted).length === 0
              ? "Write a few Markdown notes, or import a conversation, and the local engine will start connecting them. NTS is unchanged: this workspace only reads your notes."
              : "No readable text notes were found. Notes with content are indexed automatically; drawing notes are skipped."
          }
          action={
            <div className="sb-row-actions">
              <button type="button" className="sb-btn sb-btn-primary" onClick={onGoToNotes}>
                Open notes
              </button>
              <button type="button" className="sb-btn" onClick={() => onGoToTab("sources")}>
                Import a source
              </button>
            </div>
          }
        />
      </div>
    );
  }

  return (
    <div className="sb-page">
      {index && (
        <div className="sb-subhead">
          <div>
            <span className="sb-eyebrow">Knowledge overview</span>
            <h2 className="sb-page-title">Your notes, as a working memory</h2>
            <p className="sb-page-sub">
              Built locally from {index.health.notes} notes and {index.health.sources} imported sources. Updated{" "}
              {timeAgo(index.builtAt)}.
            </p>
          </div>
          <div className="sb-row-actions">
            <button type="button" className="sb-btn" onClick={() => onGoToTab("sources")}>
              Add source
            </button>
            <button
              type="button"
              className="sb-btn sb-btn-primary"
              onClick={() => void brain.runAllAgents()}
              disabled={brain.runningAgent !== null || brain.indexing}
            >
              {brain.runningAgent === "all" ? "Agents running…" : "Run all agents"}
            </button>
          </div>
        </div>
      )}

      <div className="sb-stats">
        <Stat label="Indexed notes" value={index.health.notes} hint="Text notes with content" />
        <Stat label="Sources" value={index.health.sources} hint="Imported conversations and documents" />
        <Stat label="Concepts" value={index.health.concepts} hint="Recurring ideas, technologies and projects" />
        <Stat label="Connections" value={index.health.relations} hint="Pairs of items that share meaningful terms" />
      </div>

      <div className="sb-grid-2">
        <div className="sb-col">
          <Panel
            title="Knowledge health"
            subtitle="Orientation, not a grade: these numbers only describe coverage of this local index."
          >
            <div className="sb-meters">
              <Meter
                label="Connected"
                value={index.health.connected}
                hint="Share of indexed items related to at least one other item"
              />
              <Meter
                label="Concept coverage"
                value={index.health.coverage}
                hint="Share of indexed items that mention at least one recurring concept"
              />
              <Meter
                label="Completeness"
                value={index.health.completeness}
                hint="Average of length, headings, explained code and links in notes"
              />
            </div>
            <p className="sb-fineprint">
              Completeness is a heuristic based on length, structure and links. A short note can be complete; treat it
              as a prompt, not a verdict.
            </p>
          </Panel>

          <Panel
            title="Needs review"
            subtitle={`${open.length} open suggestion${open.length === 1 ? "" : "s"} from the local agents`}
            actions={
              <button type="button" className="sb-link-btn" onClick={() => onGoToTab("review")}>
                Open review
              </button>
            }
          >
            {topSuggestions.length === 0 ? (
              <div className="sb-inline-empty">
                <p>No suggestions yet. Run the agents to look for gaps, duplicates, links and outdated claims.</p>
                <button
                  type="button"
                  className="sb-btn sb-btn-small"
                  onClick={() => void brain.runAllAgents()}
                  disabled={brain.runningAgent !== null}
                >
                  Run agents
                </button>
              </div>
            ) : (
              <div className="sb-signal-list">
                {topSuggestions.map((suggestion) => (
                  <button
                    type="button"
                    key={suggestion.id}
                    className="sb-signal-row"
                    onClick={() => onGoToTab("review")}
                  >
                    <Badge tone={`kind-${suggestion.kind}`}>{KIND_LABEL[suggestion.kind]}</Badge>
                    <span className="sb-signal-title">{suggestion.title}</span>
                    <span className="sb-signal-confidence">{confidenceLabel(suggestion.confidence)}</span>
                  </button>
                ))}
              </div>
            )}
          </Panel>
        </div>

        <div className="sb-col">
          <Panel title="Pick up where you left off">
            <div className="sb-continue-list">
              {lastAnswer ? (
                <button type="button" className="sb-continue-row" onClick={() => onGoToTab("assistant")}>
                  <span className="sb-continue-kicker">Last answer</span>
                  <span className="sb-continue-text">
                    {lastAnswer.text.replace(/\s+/g, " ").slice(0, 130)}
                    {lastAnswer.text.length > 130 ? "…" : ""}
                  </span>
                </button>
              ) : (
                <button type="button" className="sb-continue-row" onClick={() => onAsk()}>
                  <span className="sb-continue-kicker">Assistant</span>
                  <span className="sb-continue-text">Ask a question across your notes, with citations.</span>
                </button>
              )}
              <button type="button" className="sb-continue-row" onClick={() => onGoToTab("research")}>
                <span className="sb-continue-kicker">Research</span>
                <span className="sb-continue-text">
                  {activeResearch.length
                    ? `${activeResearch.length} brief${activeResearch.length === 1 ? "" : "s"} waiting to be run with a provider.`
                    : "Turn a gap into a brief you can run with the configured provider."}
                </span>
              </button>
            </div>
          </Panel>

          <Panel title="Signals" subtitle="What the agents found in this index">
            <div className="sb-signal-grid">
              {SIGNALS.map((signal) => (
                <button
                  type="button"
                  key={signal.kind}
                  className="sb-signal-card"
                  onClick={() => onGoToTab("review")}
                >
                  <span className={`sb-signal-number ${counts.get(signal.kind) ? "is-hot" : ""}`}>
                    {counts.get(signal.kind) ?? 0}
                  </span>
                  <span className="sb-signal-label">{signal.label}</span>
                </button>
              ))}
            </div>
          </Panel>

          <Panel
            title="Recent activity"
            actions={
              <button type="button" className="sb-link-btn" onClick={() => onGoToTab("activity")}>
                View all
              </button>
            }
          >
            {brain.store.activity.length === 0 ? (
              <p className="sb-fineprint">Nothing logged yet. Every import, agent run and accepted suggestion appears here.</p>
            ) : (
              <ol className="sb-activity-mini">
                {brain.store.activity.slice(0, 5).map((event) => (
                  <li key={event.id}>
                    <span className={`sb-dot sb-dot-${event.kind}`} aria-hidden="true" />
                    <span>{event.message}</span>
                    <time>{timeAgo(event.at)}</time>
                  </li>
                ))}
              </ol>
            )}
          </Panel>
        </div>
      </div>
    </div>
  );
}
