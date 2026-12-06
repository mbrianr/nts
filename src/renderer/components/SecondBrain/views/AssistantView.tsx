import React, { useEffect, useMemo, useRef, useState } from "react";
import type { SecondBrainApi } from "../../../second-brain/useSecondBrain";
import { timeAgo } from "../../../second-brain/ids";
import { AI_PROVIDER_LABEL, AI_PROVIDER_ORDER } from "../../../second-brain/ai";
import { truncate } from "../../../second-brain/text";
import { Badge, EmptyState, MarkdownLite, Panel } from "../shared";
import type { TabKey } from "../tab";

interface Props {
  brain: SecondBrainApi;
  seed: string | null;
  onSeedConsumed: () => void;
  onGoToTab: (tab: TabKey) => void;
}

export default function AssistantView({ brain, seed, onSeedConsumed, onGoToTab }: Props) {
  const [question, setQuestion] = useState("");
  const [notePrompt, setNotePrompt] = useState("");
  const [writeOpen, setWriteOpen] = useState(false);
  const [expandOpen, setExpandOpen] = useState(false);
  const [scope, setScope] = useState<"all" | "notes" | "sources">("all");
  const [folder, setFolder] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const index = brain.index;

  useEffect(() => {
    if (!seed) return;
    setQuestion(seed);
    onSeedConsumed();
    inputRef.current?.focus();
  }, [seed, onSeedConsumed]);

  useEffect(() => {
    const node = scrollRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [brain.store.chat.length, brain.pendingChat]);

  const suggestions = useMemo(() => {
    if (!index) return [];
    return [...index.concepts.values()]
      .filter((concept) => concept.docIds.length >= 2)
      .sort((a, b) => b.docIds.length - a.docIds.length)
      .slice(0, 4)
      .map((concept) => `What do my notes say about ${concept.label}?`);
  }, [index]);

  const send = () => {
    const value = question.trim();
    if (!value || brain.pendingChat) return;
    setQuestion("");
    void brain.ask(value, scope, folder || null);
  };

  // The hook derives these from the folder table, so empty folders are
  // selectable too, not just folders that happen to contain indexed notes.
  const folderPaths = brain.folderOptions;

  const ai = brain.store.settings.ai;
  const enabledProviders = AI_PROVIDER_ORDER.filter(
    (id) => ai[id].enabled && (id === "ollama" || ai.allowCloud),
  );
  const provider = enabledProviders.length
    ? enabledProviders.map((id) => AI_PROVIDER_LABEL[id]).join(" → ")
    : "Local engine";

  const questionBefore = (messageIndex: number) => {
    for (let cursor = messageIndex - 1; cursor >= 0; cursor -= 1) {
      const previous = brain.store.chat[cursor];
      if (previous?.role === "user") return previous.text;
    }
    return "";
  };

  return (
    <div className="sb-assistant">
      <div className="sb-chat">
        <div className="sb-chat-toolbar">
          <div>
            <span className="sb-eyebrow">Grounded assistant</span>
            <h2 className="sb-page-title">Ask your knowledge base</h2>
          </div>
          <div className="sb-chat-toolbar-meta">
            <button
              type="button"
              className="sb-btn sb-btn-small"
              onClick={() => setWriteOpen(true)}
              disabled={!index || brain.draftingNote}
            >
              Write a note
            </button>
            <button
              type="button"
              className="sb-btn sb-btn-small"
              onClick={() => setExpandOpen(true)}
              disabled={!index || brain.expandingNote}
            >
              Expand a note
            </button>
            <Badge tone={enabledProviders.length ? "accent" : "local"}>{provider}</Badge>
            <span>
              {index ? `${index.health.notes} notes · ${index.health.sources} sources` : "Indexing…"}
            </span>
          </div>
        </div>

        <div className="sb-chat-scroll" ref={scrollRef}>
          {brain.store.chat.length === 0 ? (
            <div className="sb-chat-welcome">
              <div className="sb-empty-mark" aria-hidden="true">
                ◈
              </div>
              <h3>Answers that show their sources</h3>
              <p>
                The assistant retrieves passages from your notes and imported sources, then answers from them.
                It will say when something is not covered — that is what the research queue is for.
              </p>
              {suggestions.length > 0 && (
                <div className="sb-suggestion-chips">
                  {suggestions.map((value) => (
                    <button
                      type="button"
                      key={value}
                      className="sb-chip-btn"
                      onClick={() => {
                        setQuestion(value);
                        inputRef.current?.focus();
                      }}
                    >
                      {value}
                    </button>
                  ))}
                </div>
              )}
              <ul className="sb-chat-facts">
                <li>Every answer cites the notes it used.</li>
                <li>If retrieval finds nothing, it says so instead of guessing.</li>
                <li>Only the cited passages leave this computer, and only if you enable a cloud provider.</li>
              </ul>
            </div>
          ) : (
            brain.store.chat.map((message, messageIndex) => (
              <article key={message.id} className={`sb-msg sb-msg-${message.role}`}>
                <div className="sb-msg-meta">
                  <span>{message.role === "user" ? "You" : "NTS"}</span>
                  <span>·</span>
                  <time>{timeAgo(message.at)}</time>
                  {message.role === "assistant" && message.provider && (
                    <Badge tone={message.provider === "local" ? "local" : "accent"}>
                      {message.provider === "local"
                        ? "Local retrieval"
                        : `${AI_PROVIDER_LABEL[message.provider]}${message.model ? ` · ${message.model}` : ""}`}
                    </Badge>
                  )}
                  {message.role === "assistant" && message.fallbackFrom && (
                    <span className="sb-fineprint">
                      fallback from {AI_PROVIDER_LABEL[message.fallbackFrom]}
                      {message.fallbackReason ? ` · ${message.fallbackReason}` : ""}
                    </span>
                  )}
                </div>
                {message.role === "assistant" ? (
                  <MarkdownLite text={message.text} />
                ) : (
                  <p className="sb-msg-text">{message.text}</p>
                )}
                {message.error && <p className="sb-inline-warning">{message.error}</p>}
                {message.role === "assistant" && (
                  <div className="sb-row-actions">
                    <button
                      type="button"
                      className="sb-link-btn"
                      disabled={brain.draftingNote}
                      onClick={() =>
                        void brain.startNoteDraft({
                          instruction: questionBefore(messageIndex),
                          sourceText: message.text,
                          folder: folder || undefined,
                        })
                      }
                    >
                      Save as note
                    </button>
                    <span className="sb-fineprint">
                      Drafts a note from this answer; you review and confirm it.
                    </span>
                  </div>
                )}
                {message.citations && message.citations.length > 0 && (
                  <div className="sb-citations">
                    <span className="sb-citations-title">Sources</span>
                    {message.citations.map((citation, indexValue) => {
                      const clickable = citation.noteId !== undefined;
                      const content = (
                        <>
                          <span className="sb-cite-num">[{indexValue + 1}]</span>
                          <span className="sb-cite-body">
                            <span className="sb-cite-title">{citation.title}</span>
                            <span className="sb-cite-excerpt">{truncate(citation.excerpt, 150)}</span>
                            {citation.origin && (
                              <span className="sb-cite-excerpt">{truncate(citation.origin, 90)}</span>
                            )}
                          </span>
                        </>
                      );
                      return clickable ? (
                        <button
                          type="button"
                          key={`${message.id}-${citation.docId}`}
                          className="sb-cite"
                          onClick={() => brain.openNote(citation.docId)}
                          title="Open this note"
                        >
                          {content}
                        </button>
                      ) : (
                        <div className="sb-cite sb-cite-static" key={`${message.id}-${citation.docId}`}>
                          {content}
                        </div>
                      );
                    })}
                  </div>
                )}
              </article>
            ))
          )}

          {brain.pendingChat && (
            <div className="sb-msg sb-msg-assistant">
              <div className="sb-msg-meta">
                <span>NTS</span>
                <span>·</span>
                <span className="sb-thinking">retrieving</span>
              </div>
              <div className="sb-typing" aria-label="Working">
                <span />
                <span />
                <span />
              </div>
            </div>
          )}
        </div>

        <div className="sb-composer">
          <textarea
            ref={inputRef}
            rows={3}
            value={question}
            placeholder={index ? "Ask about a decision, a concept, a project…" : "Waiting for the index…"}
            disabled={!index || brain.indexing}
            onChange={(event) => setQuestion(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                send();
              }
            }}
          />
          <div className="sb-composer-row">
            <label className="sb-scope">
              Search
              <select value={scope} onChange={(event) => setScope(event.target.value as typeof scope)}>
                <option value="all">All knowledge</option>
                <option value="notes">Notes only</option>
                <option value="sources">Sources only</option>
              </select>
            </label>
            <label className="sb-scope">
              Folder
              <select value={folder} onChange={(event) => setFolder(event.target.value)}>
                <option value="">All folders</option>
                {folderPaths.map((path) => (
                  <option key={path} value={path}>
                    {path}
                  </option>
                ))}
              </select>
            </label>
            <div className="sb-composer-actions">
              <span className="sb-composer-hint">Enter to send · Shift+Enter for a new line</span>
              {brain.pendingChat ? (
                <button type="button" className="sb-btn" onClick={brain.stopAsk}>
                  Stop
                </button>
              ) : null}
              <button
                type="button"
                className="sb-btn sb-btn-primary"
                onClick={send}
                disabled={!question.trim() || !index || brain.pendingChat}
              >
                Ask
              </button>
            </div>
          </div>
        </div>
      </div>

      <aside className="sb-rail">
        <Panel title="Write a note" className="sb-rail-panel">
          <p className="sb-rail-text">
            The AI drafts the note, checks it against existing notes, removes links to notes that do not exist
            and files it in a folder it creates for you. Nothing is written until you confirm it.
          </p>
          <textarea
            className="sb-write-input"
            rows={3}
            value={notePrompt}
            placeholder="A decision, a topic, what the note should capture…"
            onChange={(event) => setNotePrompt(event.target.value)}
            disabled={!index || brain.draftingNote}
          />
          <button
            type="button"
            className="sb-btn sb-btn-small sb-btn-primary"
            onClick={() => {
              if (!notePrompt.trim()) return;
              void brain.startNoteDraft({ instruction: notePrompt, folder: folder || undefined });
            }}
            disabled={!notePrompt.trim() || !index || brain.draftingNote}
          >
            {brain.draftingNote ? "Drafting…" : "Draft note"}
          </button>
        </Panel>

        <Panel title="How it answers" className="sb-rail-panel">
          <p className="sb-rail-text">
            Passages are ranked with a local BM25 index combined with a local vector score, so misspellings and shared
            stems still find their note. Everything runs offline with no model download or API cost. When a provider is
            configured, only those passages and the recent turns are sent. The answer cites its sources; if evidence is
            missing, it says so.
          </p>
          <button type="button" className="sb-link-btn" onClick={() => onGoToTab("settings")}>
            Provider settings
          </button>
        </Panel>

        <Panel title="Index" className="sb-rail-panel">
          <dl className="sb-def-list">
            <div>
              <dt>Documents</dt>
              <dd>{index?.docs.length ?? "—"}</dd>
            </div>
            <div>
              <dt>Passages</dt>
              <dd>{index?.chunks.length ?? "—"}</dd>
            </div>
            <div>
              <dt>Built</dt>
              <dd>{index ? timeAgo(index.builtAt) : "—"}</dd>
            </div>
            <div>
              <dt>Excluded</dt>
              <dd>{brain.store.settings.excludeNoteIds.length}</dd>
            </div>
          </dl>
          <button type="button" className="sb-btn sb-btn-small" onClick={brain.rebuild} disabled={brain.indexing}>
            {brain.indexing ? "Rebuilding…" : "Rebuild index"}
          </button>
        </Panel>

        <Panel title="Privacy" className="sb-rail-panel">
          <p className="sb-rail-text">
            Retrieval, ranking and citations run in this window. Gemini and OpenRouter are used only after you allow
            cloud providers; Ollama only accepts loopback URLs. The provider and model are shown on every answer.
          </p>
        </Panel>
      </aside>

      <WriteNoteDialog
        brain={brain}
        folder={folder || undefined}
        open={writeOpen}
        onClose={() => setWriteOpen(false)}
      />
      {expandOpen && <ExpandNoteDialog brain={brain} onClose={() => setExpandOpen(false)} />}
      <NoteDraftDialog brain={brain} />
    </div>
  );
}

function WriteNoteDialog({
  brain,
  folder,
  open,
  onClose,
}: {
  brain: SecondBrainApi;
  folder?: string;
  open: boolean;
  onClose: () => void;
}) {
  const [instruction, setInstruction] = useState("");
  const [drafting, setDrafting] = useState(false);

  useEffect(() => {
    if (open) {
      setInstruction("");
      setDrafting(false);
    }
  }, [open]);

  if (!open) return null;

  const draft = async () => {
    const value = instruction.trim();
    if (!value) return;
    setDrafting(true);
    const started = await brain.startNoteDraft({ instruction: value, folder });
    setDrafting(false);
    if (started) onClose();
  };

  return (
    <div className="sb-modal-overlay" role="dialog" aria-modal="true" aria-label="Write a note">
      <div className="sb-modal">
        <header className="sb-modal-head">
          <div>
            <h2>Write a note</h2>
            <p>
              Describe what the note should capture. The AI drafts it, checks existing notes for overlap and
              proposes a folder; you review everything before it is saved.
            </p>
          </div>
          <button type="button" className="sb-link-btn" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="sb-modal-body">
          <div className="sb-form">
            <label>
              What should the note cover?
              <textarea
                rows={5}
                value={instruction}
                placeholder="A decision, a topic, what the note should capture…"
                onChange={(event) => setInstruction(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                    event.preventDefault();
                    void draft();
                  }
                }}
              />
            </label>
          </div>
        </div>
        <footer className="sb-modal-footer">
          <button type="button" className="sb-btn" onClick={onClose} disabled={drafting}>
            Cancel
          </button>
          <button
            type="button"
            className="sb-btn sb-btn-primary"
            onClick={() => void draft()}
            disabled={!instruction.trim() || drafting || brain.draftingNote}
          >
            {drafting || brain.draftingNote ? "Drafting…" : "Draft note"}
          </button>
        </footer>
      </div>
    </div>
  );
}

function ExpandNoteDialog({ brain, onClose }: { brain: SecondBrainApi; onClose: () => void }) {
  const notes = useMemo(
    () =>
      (brain.index?.docs ?? [])
        .filter((doc) => doc.kind === "note")
        .sort((a, b) => a.title.localeCompare(b.title)),
    [brain.index],
  );
  const [docId, setDocId] = useState(notes[0]?.id ?? "");
  const [running, setRunning] = useState(false);

  const run = async () => {
    if (!docId) return;
    setRunning(true);
    const expanded = await brain.expandNote(docId);
    setRunning(false);
    if (expanded) onClose();
  };

  return (
    <div className="sb-modal-overlay" role="dialog" aria-modal="true" aria-label="Expand a note">
      <div className="sb-modal">
        <header className="sb-modal-head">
          <div>
            <h2>Expand a note</h2>
            <p>
              The AI rewrites the note with context from related notes. The result arrives in Review as a
              diff; nothing is written until you apply it, and the previous body is saved first.
            </p>
          </div>
          <button type="button" className="sb-link-btn" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="sb-modal-body">
          <div className="sb-form">
            <label>
              Note
              <select value={docId} onChange={(event) => setDocId(event.target.value)}>
                {notes.map((doc) => (
                  <option key={doc.id} value={doc.id}>
                    {doc.title}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {notes.length === 0 && (
            <p className="sb-inline-warning">There are no indexed notes to expand yet.</p>
          )}
          <p className="sb-fineprint">
            Expansion uses the notes closest to this one. If they add nothing, the note is sent back unchanged
            and nothing is queued.
          </p>
        </div>
        <footer className="sb-modal-footer">
          <button type="button" className="sb-btn" onClick={onClose} disabled={running}>
            Cancel
          </button>
          <button
            type="button"
            className="sb-btn sb-btn-primary"
            onClick={() => void run()}
            disabled={!docId || running || brain.expandingNote}
          >
            {running || brain.expandingNote ? "Expanding…" : "Expand"}
          </button>
        </footer>
      </div>
    </div>
  );
}

function NoteDraftDialog({ brain }: { brain: SecondBrainApi }) {
  const draft = brain.noteDraft;
  const [title, setTitle] = useState("");
  const [folderPath, setFolderPath] = useState("");
  const [tags, setTags] = useState("");
  const [body, setBody] = useState("");
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    if (!draft) return;
    setTitle(draft.plan.title);
    setFolderPath(draft.plan.folder);
    setTags(draft.plan.tags.join(", "));
    setBody(draft.plan.body);
    setCreating(false);
  }, [draft]);

  if (!draft) return null;

  const provider = draft.provider
    ? `${AI_PROVIDER_LABEL[draft.provider]}${draft.model ? ` · ${draft.model}` : ""}`
    : "Local capture";
  const tooShort = body.trim().length < 40 || !title.trim();

  const create = async () => {
    setCreating(true);
    const created = await brain.createDraftNote({
      title,
      folder: folderPath,
      tags: tags.split(",").map((tag) => tag.trim()).filter(Boolean),
      body,
    });
    setCreating(false);
    if (!created) return;
  };

  return (
    <div className="sb-modal-overlay" role="dialog" aria-modal="true" aria-label="Draft note">
      <div className="sb-modal sb-modal-wide">
        <header className="sb-modal-head">
          <div>
            <h2>Draft note</h2>
            <p>
              {provider} wrote this draft. Edit anything before saving; NTS checked the links and nearby notes,
              and the folder is created if it does not exist yet.
            </p>
          </div>
          <button type="button" className="sb-link-btn" onClick={brain.discardDraftNote}>
            Close
          </button>
        </header>

        <div className="sb-modal-body">
          {draft.duplicate && (
            <p className="sb-inline-warning">
              “{draft.duplicate.title}” already covers this ({Math.round(draft.duplicate.score * 100)}% overlap).
              Saving adds a second note; extend the existing one instead if it says the same thing.
            </p>
          )}
          {draft.brokenLinks.length > 0 && (
            <p className="sb-fineprint">
              Removed {draft.brokenLinks.length} link{draft.brokenLinks.length === 1 ? "" : "s"} to notes that do
              not exist: {draft.brokenLinks.slice(0, 4).join(", ")}
              {draft.brokenLinks.length > 4 ? "…" : ""}. Their text was kept.
            </p>
          )}
          {draft.links.length > 0 && (
            <p className="sb-fineprint">Links: {draft.links.slice(0, 6).join(", ")}</p>
          )}

          <div className="sb-form sb-form-grid">
            <label>
              Title
              <input value={title} onChange={(event) => setTitle(event.target.value)} />
            </label>
            <label>
              Folder
              <input
                value={folderPath}
                list="sb-draft-folders"
                placeholder="AI Brain/Projects"
                onChange={(event) => setFolderPath(event.target.value)}
              />
              <datalist id="sb-draft-folders">
                {brain.folderOptions.map((path) => (
                  <option key={path} value={path} />
                ))}
              </datalist>
            </label>
            <label className="sb-span-2">
              Tags
              <input
                value={tags}
                placeholder="decision, design"
                onChange={(event) => setTags(event.target.value)}
              />
            </label>
            <label className="sb-span-2">
              Body
              <textarea rows={14} value={body} onChange={(event) => setBody(event.target.value)} />
            </label>
          </div>
          <p className="sb-fineprint">
            The note is indexed right after it is saved, so the assistant can find it in later questions.
          </p>
        </div>

        <footer className="sb-modal-footer">
          <button type="button" className="sb-btn" onClick={brain.discardDraftNote} disabled={creating}>
            Discard
          </button>
          <button
            type="button"
            className="sb-btn sb-btn-primary"
            onClick={() => void create()}
            disabled={creating || tooShort}
          >
            {creating ? "Creating…" : "Create note"}
          </button>
        </footer>
      </div>
    </div>
  );
}
