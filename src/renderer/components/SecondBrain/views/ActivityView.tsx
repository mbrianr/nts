import React, { useMemo, useState } from "react";
import type { SecondBrainApi } from "../../../second-brain/useSecondBrain";
import type { ActivityEvent, ActivityKind } from "../../../second-brain/types";
import { formatDate, timeAgo } from "../../../second-brain/ids";
import { EmptyState, Modal, Panel } from "../shared";

interface Props {
  brain: SecondBrainApi;
}

const KINDS: { id: ActivityKind | "all"; label: string }[] = [
  { id: "all", label: "All" },
  { id: "agent", label: "Agents" },
  { id: "suggestion", label: "Review" },
  { id: "edit", label: "Edits" },
  { id: "research", label: "Research" },
  { id: "import", label: "Sources" },
  { id: "chat", label: "Assistant" },
  { id: "settings", label: "Settings" },
];

function dayLabel(timestamp: number): string {
  const date = new Date(timestamp);
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return "Today";
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
  return date.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
}

export default function ActivityView({ brain }: Props) {
  const [kind, setKind] = useState<ActivityKind | "all">("all");
  const [restoreId, setRestoreId] = useState<string | null>(null);
  const events = brain.store.activity;
  const versions = brain.store.versions;

  const grouped = useMemo(() => {
    const filtered = kind === "all" ? events : events.filter((event) => event.kind === kind);
    const groups: { label: string; items: ActivityEvent[] }[] = [];
    for (const event of filtered) {
      const label = dayLabel(event.at);
      const last = groups[groups.length - 1];
      if (last && last.label === label) last.items.push(event);
      else groups.push({ label, items: [event] });
    }
    return groups;
  }, [events, kind]);

  const version = versions.find((item) => item.id === restoreId) ?? null;

  return (
    <div className="sb-page sb-page-wide">
      <div className="sb-subhead">
        <div>
          <span className="sb-eyebrow">Local audit trail</span>
          <h2 className="sb-page-title">Activity</h2>
          <p className="sb-page-sub">
            What this workspace did, in order. Messages and metadata only — source text and note bodies are never
            written to this log.
          </p>
        </div>
      </div>

      <div className="sb-grid-2">
        <Panel
          title="Timeline"
          subtitle={`${events.length} event${events.length === 1 ? "" : "s"}`}
          actions={
            <div className="sb-filter-bar">
              {KINDS.map((item) => (
                <button
                  type="button"
                  key={item.id}
                  className={`sb-filter${kind === item.id ? " is-active" : ""}`}
                  onClick={() => setKind(item.id)}
                >
                  {item.label}
                </button>
              ))}
            </div>
          }
        >
          {grouped.length === 0 ? (
            <EmptyState
              title="Nothing recorded"
              body="Imports, agent runs, accepted suggestions and research actions appear here. Start by running an agent or importing a source."
            />
          ) : (
            <div className="sb-timeline">
              {grouped.map((group) => (
                <div className="sb-timeline-group" key={group.label}>
                  <h4>{group.label}</h4>
                  <ol>
                    {group.items.map((event) => (
                      <li key={event.id}>
                        <span className={`sb-dot sb-dot-${event.kind}`} aria-hidden="true" />
                        <div className="sb-timeline-body">
                          <p>{event.message}</p>
                          <div className="sb-timeline-meta">
                            <span>{event.kind}</span>
                            {event.meta && <span>{event.meta}</span>}
                            <time title={formatDate(event.at)}>{timeAgo(event.at)}</time>
                          </div>
                        </div>
                      </li>
                    ))}
                  </ol>
                </div>
              ))}
            </div>
          )}
        </Panel>

        <div className="sb-col">
          <Panel
            title="Note snapshots"
            subtitle="Saved before an accepted link edit. Restoring replaces the note body with the snapshot."
          >
            {versions.length === 0 ? (
              <p className="sb-fineprint">
                No snapshots yet. A snapshot is created automatically when you accept a link suggestion.
              </p>
            ) : (
              <ul className="sb-version-list">
                {versions.slice(0, 30).map((item) => (
                  <li key={item.id}>
                    <div>
                      <strong>{item.noteTitle}</strong>
                      <span>{item.reason}</span>
                      <small>{formatDate(item.at)}</small>
                    </div>
                    <button type="button" className="sb-btn sb-btn-small" onClick={() => setRestoreId(item.id)}>
                      Restore
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel title="Storage" subtitle="Everything here is stored per account on this computer.">
            <dl className="sb-def-list">
              <div>
                <dt>Local data</dt>
                <dd>{(brain.storage.bytes / 1024).toFixed(0)} KB</dd>
              </div>
              <div>
                <dt>Suggestions</dt>
                <dd>{brain.store.suggestions.length}</dd>
              </div>
              <div>
                <dt>Research briefs</dt>
                <dd>{brain.store.research.length}</dd>
              </div>
              <div>
                <dt>Chat messages</dt>
                <dd>{brain.store.chat.length}</dd>
              </div>
            </dl>
            {brain.storage.error && <p className="sb-inline-warning">{brain.storage.error}</p>}
          </Panel>
        </div>
      </div>

      <Modal
        open={version !== null}
        title="Restore this snapshot?"
        subtitle={version ? `${version.noteTitle} · ${formatDate(version.at)}` : undefined}
        onClose={() => setRestoreId(null)}
        footer={
          <>
            <button type="button" className="sb-btn" onClick={() => setRestoreId(null)}>
              Cancel
            </button>
            <button
              type="button"
              className="sb-btn sb-btn-primary"
              onClick={async () => {
                if (restoreId) await brain.restoreVersion(restoreId);
                setRestoreId(null);
              }}
            >
              Restore note
            </button>
          </>
        }
      >
        <p className="sb-body-text">
          The current body of the note will be replaced. NTS snapshots the current body first, so you can undo this
          from the same list if needed.
        </p>
        {version && <pre className="sb-source-content">{version.content}</pre>}
      </Modal>
    </div>
  );
}
