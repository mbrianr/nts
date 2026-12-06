import React, { useMemo, useState } from "react";
import type { SecondBrainApi } from "../../../second-brain/useSecondBrain";
import type { ResearchTask, Suggestion, SuggestionKind, SuggestionStatus } from "../../../second-brain/types";
import { diffLines } from "../../../second-brain/diff";
import { timeAgo } from "../../../second-brain/ids";
import { EmptyState, KIND_LABEL, Modal, Panel } from "../shared";
import type { TabKey } from "../tab";

interface Props {
  brain: SecondBrainApi;
  onGoToTab: (tab: TabKey) => void;
}

type StatusFilter = SuggestionStatus | "all";

const STATUS_FILTERS: { id: StatusFilter; label: string; status?: SuggestionStatus }[] = [
  { id: "open", label: "Open", status: "open" },
  { id: "accepted", label: "Accepted", status: "accepted" },
  { id: "dismissed", label: "Dismissed", status: "dismissed" },
  { id: "all", label: "All" },
];

const KINDS: SuggestionKind[] = [
  "gap",
  "link",
  "tag",
  "folder",
  "cluster",
  "duplicate",
  "contradiction",
  "stale",
  "synthesis",
  "summary",
  "code",
];

function confidenceLabel(value: number): string {
  if (value >= 0.65) return "High confidence";
  if (value >= 0.45) return "Medium confidence";
  return "Low confidence";
}

function primaryLabel(suggestion: Suggestion): string {
  switch (suggestion.kind) {
    case "gap":
      return "Create research brief";
    case "link":
    case "tag":
      return "Review change";
    case "folder":
      return "Move note";
    case "cluster":
      return "Create in AI Brain";
    case "synthesis":
    case "summary":
      return "Edit draft";
    default:
      return "Acknowledge";
  }
}

function actionHint(suggestion: Suggestion): string {
  switch (suggestion.kind) {
    case "gap":
      return "Adds a queued brief. No note is edited.";
    case "link":
      return "Adds a link after saving a snapshot.";
    case "tag":
      return "Adds tags without touching the body.";
    case "folder":
      return "Moves the note to another folder. The body is unchanged.";
    case "cluster":
      return "Creates a folder in AI Brain with a note linking your notes. They are not moved.";
    case "synthesis":
    case "summary":
      return "Creates a new draft note; the original stays intact.";
    case "duplicate":
    case "contradiction":
    case "stale":
    case "code":
      return "Marks it reviewed. You decide what to edit.";
    default:
      return "";
  }
}

export default function ReviewView({ brain, onGoToTab }: Props) {
  const [status, setStatus] = useState<StatusFilter>("open");
  const [kind, setKind] = useState<SuggestionKind | "all">("all");
  const [active, setActive] = useState<Suggestion | null>(null);
  const [draftTitle, setDraftTitle] = useState("");
  const [draftBody, setDraftBody] = useState("");
  const [applying, setApplying] = useState(false);
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const [proposalApplying, setProposalApplying] = useState(false);
  const [notice, setNotice] = useState<{ text: string; tab?: TabKey } | null>(null);

  const index = brain.index;
  const suggestions = brain.store.suggestions;

  const statusCounts = useMemo(() => {
    const result: Record<StatusFilter, number> = { open: 0, accepted: 0, dismissed: 0, all: suggestions.length };
    for (const suggestion of suggestions) {
      if (suggestion.status === "open") result.open++;
      if (suggestion.status === "accepted") result.accepted++;
      if (suggestion.status === "dismissed") result.dismissed++;
    }
    return result;
  }, [suggestions]);

  const visible = useMemo(() => {
    return suggestions
      .filter((suggestion) => (status === "all" ? true : suggestion.status === status))
      .filter((suggestion) => (kind === "all" ? true : suggestion.kind === kind))
      .sort((a, b) => {
        if (a.status === "open" && b.status !== "open") return -1;
        if (b.status === "open" && a.status !== "open") return 1;
        return b.confidence - a.confidence || b.createdAt - a.createdAt;
      });
  }, [suggestions, status, kind]);

  const isDraft = active?.kind === "synthesis" || active?.kind === "summary";
  const preview = active && !isDraft ? brain.previewSuggestion(active) : null;

  const researchUpdates = useMemo(
    () => brain.store.research.filter((task) => task.proposal && !task.proposal.appliedAt),
    [brain.store.research],
  );
  const activeTask = activeTaskId ? researchUpdates.find((task) => task.id === activeTaskId) ?? null : null;
  const activeDiff = useMemo(
    () => (activeTask?.proposal ? diffLines(activeTask.proposal.before, activeTask.proposal.after) : null),
    [activeTask],
  );

  const openModal = (suggestion: Suggestion) => {
    setActive(suggestion);
    setDraftTitle(suggestion.payload?.draftTitle ?? "");
    setDraftBody(suggestion.payload?.draftBody ?? "");
  };

  const handlePrimary = async (suggestion: Suggestion) => {
    if (suggestion.kind === "gap") {
      const ok = await brain.acceptSuggestion(suggestion);
      if (ok) setNotice({ text: "Research brief created in the Research tab.", tab: "research" });
      return;
    }
    if (suggestion.kind === "folder") {
      const ok = await brain.acceptSuggestion(suggestion);
      if (ok) setNotice({ text: "Note moved to the suggested folder." });
      return;
    }
    if (suggestion.kind === "link" || suggestion.kind === "tag" || suggestion.kind === "synthesis" || suggestion.kind === "summary") {
      openModal(suggestion);
      return;
    }
    const ok = await brain.acceptSuggestion(suggestion);
    if (ok) setNotice({ text: "Marked as reviewed. No note content was changed." });
  };

  const apply = async () => {
    if (!active) return;
    setApplying(true);
    const ok = await brain.acceptSuggestion(
      active,
      isDraft ? { title: draftTitle, body: draftBody } : undefined,
    );
    setApplying(false);
    if (!ok) return;
    if (active.kind === "synthesis" || active.kind === "summary") {
      setNotice({ text: "Draft note created. Open it from All Notes to edit." });
    } else if (active.kind === "link") {
      setNotice({ text: "Link added. A snapshot of the previous note is available in Activity." });
    } else {
      setNotice({ text: "Tags added." });
    }
    setActive(null);
  };

  const applyProposal = async () => {
    if (!activeTask) return;
    setProposalApplying(true);
    const ok = await brain.applyResearchProposal(activeTask.id);
    setProposalApplying(false);
    if (!ok) return;
    setActiveTaskId(null);
    setNotice({ text: "Research update applied. A snapshot of the previous note is available in Activity." });
  };

  const discardProposal = (task: ResearchTask) => {
    brain.discardResearchProposal(task.id);
    if (activeTaskId === task.id) setActiveTaskId(null);
    setNotice({ text: "Research update discarded. The note was not changed." });
  };

  const renderUpdateCard = (task: ResearchTask) => {
    const proposal = task.proposal;
    if (!proposal) return null;
    const stats = diffLines(proposal.before, proposal.after);
    return (
      <article key={task.id} className="sb-review-card sb-tone-research">
        <div className="sb-review-head">
          <span className="sb-kind sb-kind-research">Research</span>
          <span className="sb-review-agent">{proposal.mode === "append" ? "Append section" : "Replace body"}</span>
          <span className="sb-review-time">{timeAgo(proposal.createdAt)}</span>
        </div>
        <h3>{task.objective}</h3>
        <p className="sb-review-detail">
          Target note: <strong>{proposal.noteTitle}</strong> · +{stats.additions} additions · −{stats.removals}{" "}
          removals
        </p>
        <div className="sb-review-actions">
          <button type="button" className="sb-btn sb-btn-primary sb-btn-small" onClick={() => setActiveTaskId(task.id)}>
            Review diff
          </button>
          <button type="button" className="sb-link-btn sb-danger-link" onClick={() => discardProposal(task)}>
            Discard
          </button>
          <span className="sb-review-hint">No note is changed until you apply. A snapshot is saved first.</span>
        </div>
      </article>
    );
  };

  const openTarget = (suggestion: Suggestion): string | null => {
    if (!index) return null;
    if (index.byId.get(suggestion.docId)?.noteId !== undefined) return suggestion.docId;
    if (suggestion.relatedDocId && index.byId.get(suggestion.relatedDocId)?.noteId !== undefined) {
      return suggestion.relatedDocId;
    }
    return null;
  };

  const renderCard = (suggestion: Suggestion) => {
    const target = openTarget(suggestion);
    const resolved = suggestion.status !== "open";
    return (
      <article
        key={suggestion.id}
        className={`sb-review-card sb-tone-${suggestion.kind}${resolved ? " is-resolved" : ""}`}
      >
        <div className="sb-review-head">
          <span className={`sb-kind sb-kind-${suggestion.kind}`}>{KIND_LABEL[suggestion.kind]}</span>
          <span className="sb-review-agent">{suggestion.agent}</span>
          <span className="sb-review-confidence">{confidenceLabel(suggestion.confidence)}</span>
          <span className="sb-review-time">{timeAgo(suggestion.createdAt)}</span>
        </div>

        <h3>{suggestion.title}</h3>
        <p className="sb-review-detail">{suggestion.detail}</p>

        {suggestion.evidence.length > 0 && (
          <div className="sb-evidence">
            {suggestion.evidence.slice(0, 3).map((quote, indexValue) => (
              <blockquote key={indexValue}>{quote}</blockquote>
            ))}
          </div>
        )}

        <div className="sb-review-actions">
          {!resolved && (
            <button type="button" className="sb-btn sb-btn-primary sb-btn-small" onClick={() => void handlePrimary(suggestion)}>
              {primaryLabel(suggestion)}
            </button>
          )}
          {target && (
            <button type="button" className="sb-btn sb-btn-small" onClick={() => brain.openNote(target)}>
              Open note
            </button>
          )}
          {suggestion.status === "open" && (
            <button
              type="button"
              className="sb-link-btn"
              onClick={() => brain.dismissSuggestion(suggestion.id)}
            >
              Dismiss
            </button>
          )}
          {suggestion.status === "dismissed" && (
            <button
              type="button"
              className="sb-link-btn"
              onClick={() => brain.restoreSuggestion(suggestion.id)}
            >
              Restore
            </button>
          )}
          {suggestion.status === "accepted" && (
            <button
              type="button"
              className="sb-link-btn"
              onClick={() => brain.restoreSuggestion(suggestion.id)}
            >
              Mark open again
            </button>
          )}
          {!resolved && <span className="sb-review-hint">{actionHint(suggestion)}</span>}
        </div>
      </article>
    );
  };

  return (
    <div className="sb-page">
      <div className="sb-subhead">
        <div>
          <span className="sb-eyebrow">Human in the loop</span>
          <h2 className="sb-page-title">Knowledge review</h2>
          <p className="sb-page-sub">
            Suggestions are proposals. Nothing is written to a note until you accept it, and link edits save a
            snapshot first. With automatic research on, its own append-only updates are applied for you.
          </p>
        </div>
        <div className="sb-row-actions">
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

      {notice && (
        <div className="sb-notice">
          <span>{notice.text}</span>
          {notice.tab && (
            <button type="button" className="sb-link-btn" onClick={() => onGoToTab(notice.tab as TabKey)}>
              Open {notice.tab === "research" ? "Research" : "the workspace"}
            </button>
          )}
          <button type="button" className="sb-icon-btn" aria-label="Dismiss" onClick={() => setNotice(null)}>
            ×
          </button>
        </div>
      )}

      {researchUpdates.length > 0 && (
        <Panel
          title="Research updates"
          subtitle={`${researchUpdates.length} prepared · nothing applied yet`}
        >
          <div className="sb-review-list">{researchUpdates.map(renderUpdateCard)}</div>
        </Panel>
      )}

      <Panel
        title="Suggestion queue"
        subtitle={`${statusCounts.open} open · ${statusCounts.accepted} accepted · ${statusCounts.dismissed} dismissed`}
        actions={
          <label className="sb-inline-select">
            Kind
            <select value={kind} onChange={(event) => setKind(event.target.value as SuggestionKind | "all")}>
              <option value="all">All kinds</option>
              {KINDS.map((value) => (
                <option value={value} key={value}>
                  {KIND_LABEL[value]}
                </option>
              ))}
            </select>
          </label>
        }
      >
        <div className="sb-filter-bar" role="tablist" aria-label="Suggestion status">
          {STATUS_FILTERS.map((filter) => (
            <button
              type="button"
              key={filter.id}
              role="tab"
              aria-selected={status === filter.id}
              className={`sb-filter${status === filter.id ? " is-active" : ""}`}
              onClick={() => setStatus(filter.id)}
            >
              {filter.label}
              <span>{statusCounts[filter.id]}</span>
            </button>
          ))}
        </div>

        {visible.length === 0 ? (
          <EmptyState
            title={status === "open" ? "Queue is clear" : "Nothing here"}
            body={
              status === "open"
                ? "No open suggestions for this filter. Run the agents again after editing notes or importing a source."
                : "No suggestions match this status and kind."
            }
            action={
              status === "open" ? (
                <button
                  type="button"
                  className="sb-btn"
                  onClick={() => void brain.runAllAgents()}
                  disabled={brain.runningAgent !== null}
                >
                  Run agents
                </button>
              ) : undefined
            }
          />
        ) : (
          <div className="sb-review-list">{visible.map(renderCard)}</div>
        )}
      </Panel>

      <Modal
        open={active !== null}
        wide
        title={isDraft ? "Create a draft note" : "Apply this change"}
        subtitle={active?.title}
        onClose={() => (applying ? undefined : setActive(null))}
        footer={
          <>
            <button type="button" className="sb-btn" onClick={() => setActive(null)} disabled={applying}>
              Cancel
            </button>
            <button type="button" className="sb-btn sb-btn-primary" onClick={() => void apply()} disabled={applying}>
              {applying ? "Applying…" : isDraft ? "Create note" : "Apply to note"}
            </button>
          </>
        }
      >
        {isDraft ? (
          <div className="sb-form">
            <label>
              Note title
              <input value={draftTitle} onChange={(event) => setDraftTitle(event.target.value)} />
            </label>
            <label>
              Draft
              <textarea
                rows={14}
                value={draftBody}
                onChange={(event) => setDraftBody(event.target.value)}
                className="sb-textarea-code"
              />
            </label>
            <p className="sb-fineprint">
              The draft is made from your notes' own sentences. Edit it before creating the note; the originals are
              not modified.
            </p>
          </div>
        ) : preview ? (
          <div className="sb-preview">
            <p className="sb-preview-target">
              Target note: <strong>{preview.noteTitle}</strong>
              {active?.kind === "tag" && " (metadata only)"}
            </p>
            {active?.kind === "tag" ? (
              <div className="sb-tag-diff">
                <div>
                  <span className="sb-diff-label">Before</span>
                  <p>{preview.before}</p>
                </div>
                <div>
                  <span className="sb-diff-label">After</span>
                  <p>{preview.after}</p>
                </div>
              </div>
            ) : (
              <div className="sb-diff">
                <div className="sb-diff-head">
                  <span>Full note after the change</span>
                  <span>Snapshot saved first</span>
                </div>
                <pre>{preview.after}</pre>
              </div>
            )}
            {!preview.changed && (
              <p className="sb-inline-warning">This link already exists. Applying will only mark the suggestion reviewed.</p>
            )}
            <p className="sb-fineprint">Only an appended section is added; existing text is not rewritten.</p>
          </div>
        ) : (
          <p className="sb-fineprint">This suggestion changed after it was generated. Re-run the agents and try again.</p>
        )}
      </Modal>

      <Modal
        open={activeTask !== null}
        wide
        title="Review research update"
        subtitle={
          activeTask?.proposal
            ? `${activeTask.proposal.noteTitle} · ${activeTask.proposal.mode === "append" ? "append section" : "replace body"}`
            : undefined
        }
        onClose={() => (proposalApplying ? undefined : setActiveTaskId(null))}
        footer={
          <>
            <button
              type="button"
              className="sb-btn"
              onClick={() => setActiveTaskId(null)}
              disabled={proposalApplying}
            >
              Cancel
            </button>
            <button
              type="button"
              className="sb-link-btn sb-danger-link"
              onClick={() => activeTask && discardProposal(activeTask)}
              disabled={proposalApplying}
            >
              Discard
            </button>
            <button
              type="button"
              className="sb-btn sb-btn-primary"
              onClick={() => void applyProposal()}
              disabled={proposalApplying || !activeTask}
            >
              {proposalApplying ? "Applying…" : "Apply update"}
            </button>
          </>
        }
      >
        {activeTask?.proposal && activeDiff ? (
          <div className="sb-research-diff">
            <div className="sb-research-diff-head">
              <span>
                Target note: <strong>{activeTask.proposal.noteTitle}</strong>
              </span>
              <span className="sb-diff-stats">
                +{activeDiff.additions} additions · −{activeDiff.removals} removals
                {activeDiff.truncated ? " · approximate for a large note" : ""}
              </span>
            </div>
            <div className="sb-diff-view" role="region" aria-label="Research update diff">
              {activeDiff.lines.map((line, index) => (
                <div key={index} className={`sb-diff-line is-${line.type}`}>
                  <span className="sb-diff-sign">
                    {line.type === "add" ? "+" : line.type === "remove" ? "−" : ""}
                  </span>
                  <span className="sb-diff-text">{line.text || " "}</span>
                </div>
              ))}
            </div>
            {activeTask.proposal.mode === "replace" && (
              <p className="sb-inline-warning">
                Replace mode rewrites the whole body. Check the removals before applying.
              </p>
            )}
            <p className="sb-fineprint">
              Applying is refused if the note changed after this diff was prepared. A snapshot is saved first;
              restore it from Activity.
            </p>
          </div>
        ) : (
          <p className="sb-fineprint">This proposal is no longer available. Prepare the update again in Research.</p>
        )}
      </Modal>
    </div>
  );
}
