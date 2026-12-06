import React, { useEffect, useMemo, useState } from "react";
import type { SecondBrainApi } from "../../../second-brain/useSecondBrain";
import type { ResearchPriority, ResearchProposalMode, ResearchStatus } from "../../../second-brain/types";
import { timeAgo } from "../../../second-brain/ids";
import { truncate } from "../../../second-brain/text";
import { Badge, EmptyState, MarkdownLite, Panel } from "../shared";
import { AI_PROVIDER_LABEL } from "../../../second-brain/ai";
import type { TabKey } from "../tab";

interface Props {
  brain: SecondBrainApi;
  onGoToTab: (tab: TabKey) => void;
}

const STATUS_LABEL: Record<ResearchStatus, string> = {
  queued: "Queued",
  running: "Running",
  dispatched: "Dispatched",
  completed: "Completed",
  failed: "Failed",
  canceled: "Canceled",
};

const STATUS_TONE: Record<ResearchStatus, string> = {
  queued: "warning",
  running: "accent",
  dispatched: "accent",
  completed: "success",
  failed: "danger",
  canceled: "muted",
};

const PRIORITY_LABEL: Record<ResearchPriority, string> = {
  low: "Low",
  normal: "Normal",
  high: "High",
};

export default function ResearchView({ brain, onGoToTab }: Props) {
  const tasks = brain.store.research;
  const [filter, setFilter] = useState<"active" | "all">("active");
  const [selectedId, setSelectedId] = useState<string | null>(tasks[0]?.id ?? null);
  const [creating, setCreating] = useState(false);
  const [objective, setObjective] = useState("");
  const [questions, setQuestions] = useState(
    "What is the current, authoritative answer?\nWhat is outdated or missing?\nWhich official sources should be cited?",
  );
  const [priority, setPriority] = useState<ResearchPriority>("normal");
  const [originTitle, setOriginTitle] = useState("");
  const [context, setContext] = useState("");
  const [resultDraft, setResultDraft] = useState("");
  const [proposalMode, setProposalMode] = useState<ResearchProposalMode>("append");
  const [notice, setNotice] = useState<string | null>(null);

  const visibleTasks = useMemo(() => {
    const list =
      filter === "active"
        ? tasks.filter(
            (task) => task.status === "queued" || task.status === "running" || task.status === "dispatched",
          )
        : tasks;
    return [...list].sort((a, b) => b.updatedAt - a.updatedAt);
  }, [tasks, filter]);

  const selected = tasks.find((task) => task.id === selectedId) ?? visibleTasks[0] ?? null;

  useEffect(() => {
    if (selectedId && tasks.some((task) => task.id === selectedId)) return;
    setSelectedId(visibleTasks[0]?.id ?? null);
  }, [tasks, selectedId, visibleTasks]);

  useEffect(() => {
    setResultDraft(selected?.result ?? "");
  }, [selected?.id, selected?.result]);

  const originDoc = useMemo(() => {
    if (!brain.index || !originTitle.trim()) return null;
    const key = originTitle.trim().toLowerCase();
    return (
      brain.index.docs.find((doc) => doc.kind === "note" && doc.title.toLowerCase() === key) ??
      brain.index.docs.find((doc) => doc.kind === "note" && doc.title.toLowerCase().includes(key)) ??
      null
    );
  }, [brain.index, originTitle]);

  const noteOptions = useMemo(() => {
    if (!brain.index) return [];
    return brain.index.docs
      .filter((doc) => doc.kind === "note")
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 300);
  }, [brain.index]);

  const create = () => {
    if (!objective.trim()) return;
    const task = brain.createResearch({
      objective: objective.trim(),
      questions: questions.split("\n").map((line) => line.trim()).filter(Boolean),
      context: context.trim() || originDoc?.text || "",
      originDocId: originDoc?.id,
      originTitle: originTitle.trim() || originDoc?.title,
      priority,
    });
    setSelectedId(task.id);
    setCreating(false);
    setObjective("");
    setOriginTitle("");
    setContext("");
    setNotice("Brief created. Run it with a configured provider when you are ready.");
  };

  const copyBrief = async (brief: string) => {
    const ok = await brain.copyText(brief);
    if (ok && selected?.status === "queued") {
      brain.updateResearch(selected.id, { status: "dispatched" });
    }
    setNotice(ok ? "Brief copied. Paste it into NTS Research or any agent." : "Could not access the clipboard.");
  };

  const saveResult = () => {
    if (!selected) return;
    if (!resultDraft.trim()) return;
    brain.updateResearch(selected.id, { result: resultDraft, status: "completed" });
    setNotice("Result saved locally as a draft, not merged into any note.");
  };

  const prepareProposal = async () => {
    if (!selected) return;
    const ok = await brain.prepareResearchProposal(selected.id, proposalMode);
    if (ok) setNotice("Diff prepared. Review it in Review before applying it to the note.");
  };

  return (
    <div className="sb-page sb-page-wide">
      <div className="sb-subhead">
        <div>
          <span className="sb-eyebrow">Research queue</span>
          <h2 className="sb-page-title">Turn gaps into briefs</h2>
          <p className="sb-page-sub">
            NTS prepares the brief and runs it with Gemini, OpenRouter or Ollama when a provider is configured.
            Results come back as drafts you review; with automatic research on, append-only updates are applied for
            you and keep a snapshot.
          </p>
        </div>
        <div className="sb-row-actions">
          <button type="button" className="sb-btn sb-btn-primary" onClick={() => setCreating((value) => !value)}>
            {creating ? "Close form" : "New brief"}
          </button>
        </div>
      </div>

      {notice && (
        <div className="sb-notice">
          <span>{notice}</span>
          <button type="button" className="sb-icon-btn" aria-label="Dismiss" onClick={() => setNotice(null)}>
            ×
          </button>
        </div>
      )}

      {creating && (
        <Panel title="New research brief" subtitle="Only the context you include is written into the brief.">
          <div className="sb-form sb-form-grid">
            <label className="sb-span-2">
              Objective
              <input
                value={objective}
                onChange={(event) => setObjective(event.target.value)}
                placeholder="What should be researched, and why?"
              />
            </label>
            <label>
              Origin note
              <input
                list="sb-note-options"
                value={originTitle}
                placeholder="Start typing a note title"
                onChange={(event) => {
                  setOriginTitle(event.target.value);
                  const match = brain.index?.docs.find(
                    (doc) => doc.kind === "note" && doc.title.toLowerCase() === event.target.value.trim().toLowerCase(),
                  );
                  if (match && !context.trim()) setContext(truncate(match.text, 3000));
                }}
              />
              <datalist id="sb-note-options">
                {noteOptions.map((doc) => (
                  <option key={doc.id} value={doc.title} />
                ))}
              </datalist>
            </label>
            <label>
              Priority
              <select value={priority} onChange={(event) => setPriority(event.target.value as ResearchPriority)}>
                <option value="low">Low</option>
                <option value="normal">Normal</option>
                <option value="high">High</option>
              </select>
            </label>
            <label className="sb-span-2">
              Questions to answer (one per line)
              <textarea rows={4} value={questions} onChange={(event) => setQuestions(event.target.value)} />
            </label>
            <label className="sb-span-2">
              Context to quote in the brief
              <textarea
                rows={5}
                value={context}
                onChange={(event) => setContext(event.target.value)}
                placeholder="Paste only the context the research needs."
              />
            </label>
          </div>
          <div className="sb-row-actions">
            <button type="button" className="sb-btn" onClick={() => setCreating(false)}>
              Cancel
            </button>
            <button type="button" className="sb-btn sb-btn-primary" onClick={create} disabled={!objective.trim()}>
              Create brief
            </button>
          </div>
        </Panel>
      )}

      <div className="sb-split">
        <Panel
          title="Briefs"
          subtitle={`${tasks.filter((task) => task.status === "queued" || task.status === "running" || task.status === "dispatched").length} active`}
          actions={
            <button
              type="button"
              className={`sb-filter${filter === "active" ? " is-active" : ""}`}
              onClick={() => setFilter(filter === "active" ? "all" : "active")}
            >
              {filter === "active" ? "Active" : "All"}
            </button>
          }
        >
          {visibleTasks.length === 0 ? (
            <div className="sb-inline-empty">
              <p>No briefs yet. Create one, or turn a gap from the review queue into research.</p>
              <button type="button" className="sb-btn sb-btn-small" onClick={() => onGoToTab("review")}>
                Open review
              </button>
            </div>
          ) : (
            <ul className="sb-task-list">
              {visibleTasks.map((task) => (
                <li key={task.id}>
                  <button
                    type="button"
                    className={`sb-task-row${selected?.id === task.id ? " is-selected" : ""}`}
                    onClick={() => setSelectedId(task.id)}
                  >
                    <span className={`sb-priority sb-priority-${task.priority}`} title={`${PRIORITY_LABEL[task.priority]} priority`} />
                    <span className="sb-task-main">
                      <span className="sb-task-title">{task.objective}</span>
                      <span className="sb-task-meta">
                        {STATUS_LABEL[task.status]} · {timeAgo(task.updatedAt)}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <div className="sb-col">
          {selected ? (
            <>
              <Panel
                title={truncate(selected.objective, 90)}
                subtitle={selected.originTitle ? `Origin: ${selected.originTitle}` : "No origin note"}
                actions={
                  <div className="sb-row-actions">
                    <Badge tone={STATUS_TONE[selected.status]}>{STATUS_LABEL[selected.status]}</Badge>
                    <Badge tone={selected.priority === "high" ? "warning" : "neutral"}>
                      {PRIORITY_LABEL[selected.priority]}
                    </Badge>
                  </div>
                }
              >
                <ol className="sb-steps">
                  <li className={selected.status !== "queued" ? "is-done" : ""}>
                    Run the brief with Gemini, OpenRouter or Ollama.
                  </li>
                  <li className={selected.status === "completed" ? "is-done" : ""}>
                    Review the generated result and its sources.
                  </li>
                  <li className={selected.status === "completed" ? "is-done" : ""}>
                    Store it as a draft note or apply it as a reviewed update.
                  </li>
                </ol>
                <div className="sb-row-actions">
                  <button
                    type="button"
                    className="sb-btn sb-btn-primary"
                    onClick={() => void brain.runResearch(selected.id)}
                    disabled={selected.status === "running"}
                  >
                    {selected.status === "running" ? "Running…" : "Run with AI"}
                  </button>
                  <button type="button" className="sb-btn" onClick={() => void copyBrief(selected.brief)}>
                    Copy brief
                  </button>
                  {selected.status === "queued" && (
                    <button
                      type="button"
                      className="sb-btn"
                      onClick={() => brain.updateResearch(selected.id, { status: "dispatched" })}
                    >
                      Mark dispatched
                    </button>
                  )}
                  {(selected.status === "queued" || selected.status === "running" || selected.status === "dispatched") && (
                    <button
                      type="button"
                      className="sb-link-btn"
                      onClick={() => void brain.cancelResearch(selected.id)}
                    >
                      Cancel
                    </button>
                  )}
                </div>
                {selected.provider && (
                  <p className="sb-fineprint">
                    Generated with {AI_PROVIDER_LABEL[selected.provider]}
                    {selected.model ? ` · ${selected.model}` : ""}
                  </p>
                )}
                {selected.error && <p className="sb-inline-warning">{selected.error}</p>}
                <p className="sb-fineprint">
                  “Dispatched” means the brief was handed to a provider or copied for manual use. A run can be
                  cancelled; a failed run keeps its error and can be retried.
                </p>
              </Panel>

              <Panel title="Brief" subtitle="Markdown you can run with a provider or any agent">
                <div className="sb-brief">
                  <MarkdownLite text={selected.brief} />
                </div>
              </Panel>

              <Panel
                title="Result"
                subtitle="Generated by the provider or pasted manually; stored locally as a draft."
              >
                <textarea
                  className="sb-result"
                  rows={8}
                  value={resultDraft}
                  onChange={(event) => setResultDraft(event.target.value)}
                  placeholder="Paste the research report, with sources…"
                />
                <div className="sb-row-actions">
                  <button type="button" className="sb-btn" onClick={saveResult} disabled={!resultDraft.trim()}>
                    Save result
                  </button>
                  <button
                    type="button"
                    className="sb-btn sb-btn-primary"
                    onClick={() => void brain.draftFromResearch(selected.id)}
                    disabled={!selected.result?.trim()}
                  >
                    Create draft note
                  </button>
                </div>
                <p className="sb-fineprint">
                  The draft cites the origin note and keeps the questions. It is not merged into the note
                  automatically; open it in All Notes to edit.
                </p>
              </Panel>

              <Panel
                title="Apply as note update"
                subtitle="Compare the result with the origin note. Applying always saves a snapshot first."
              >
                {!selected.originTitle ? (
                  <p className="sb-fineprint">
                    This brief has no origin note. Use “Create draft note” above, or create a brief from a note.
                  </p>
                ) : selected.proposal && !selected.proposal.appliedAt ? (
                  <div className="sb-col">
                    <p className="sb-body-text">
                      Update prepared for <strong>{selected.proposal.noteTitle}</strong> ·{" "}
                      {selected.proposal.mode === "append"
                        ? "append a new section"
                        : "replace the note body"}
                      .
                    </p>
                    <div className="sb-row-actions">
                      <button type="button" className="sb-btn sb-btn-primary" onClick={() => onGoToTab("review")}>
                        Review diff
                      </button>
                      <button
                        type="button"
                        className="sb-link-btn sb-danger-link"
                        onClick={() => brain.discardResearchProposal(selected.id)}
                      >
                        Discard proposal
                      </button>
                    </div>
                  </div>
                ) : selected.proposal?.appliedAt ? (
                  <div className="sb-col">
                    <p className="sb-body-text">
                      Applied {new Date(selected.proposal.appliedAt).toLocaleString()}. The previous body is in
                      Activity as a snapshot.
                    </p>
                    <div className="sb-row-actions">
                      <button
                        type="button"
                        className="sb-btn"
                        onClick={() => brain.openNote(`note:${selected.proposal?.noteId ?? ""}`)}
                      >
                        Open note
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="sb-form sb-form-grid">
                      <label>
                        Mode
                        <select
                          value={proposalMode}
                          onChange={(event) => setProposalMode(event.target.value as ResearchProposalMode)}
                        >
                          <option value="append">Append a research section (recommended)</option>
                          <option value="replace">Replace the note body</option>
                        </select>
                      </label>
                      <div className="sb-span-2 sb-row-actions">
                        <button
                          type="button"
                          className="sb-btn sb-btn-primary"
                          onClick={() => void prepareProposal()}
                          disabled={!selected.result?.trim()}
                        >
                          Prepare diff
                        </button>
                        <span className="sb-fineprint">
                          Nothing is written yet. You will review the lines in Review.
                        </span>
                      </div>
                    </div>
                    <p className="sb-fineprint">
                      Append keeps the note intact and adds a dated section. Replace is riskier and should only be
                      used when the result is a complete rewrite.
                    </p>
                  </>
                )}
              </Panel>
            </>
          ) : (
            <Panel title="Research detail">
              <EmptyState
                title="Select a brief"
                body="Choose a brief on the left, or create one from a gap in the review queue."
                action={
                  <button type="button" className="sb-btn" onClick={() => setCreating(true)}>
                    New brief
                  </button>
                }
              />
            </Panel>
          )}
        </div>
      </div>
    </div>
  );
}
