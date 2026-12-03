import React, { useEffect, useMemo, useRef, useState } from "react";
import type { SecondBrainApi } from "../../../second-brain/useSecondBrain";
import { timeAgo } from "../../../second-brain/ids";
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
  const [scope, setScope] = useState<"all" | "notes" | "sources">("all");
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
    void brain.ask(value, scope);
  };

  const provider = brain.store.settings.ollama.enabled
    ? `Ollama · ${brain.store.settings.ollama.model || "no model"}`
    : "Local engine";

  return (
    <div className="sb-assistant">
      <div className="sb-chat">
        <div className="sb-chat-toolbar">
          <div>
            <span className="sb-eyebrow">Grounded assistant</span>
            <h2 className="sb-page-title">Ask your knowledge base</h2>
          </div>
          <div className="sb-chat-toolbar-meta">
            <Badge tone={brain.store.settings.ollama.enabled ? "accent" : "local"}>{provider}</Badge>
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
                <li>Nothing leaves this computer unless you enable loopback Ollama yourself.</li>
              </ul>
            </div>
          ) : (
            brain.store.chat.map((message) => (
              <article key={message.id} className={`sb-msg sb-msg-${message.role}`}>
                <div className="sb-msg-meta">
                  <span>{message.role === "user" ? "You" : "NTS"}</span>
                  <span>·</span>
                  <time>{timeAgo(message.at)}</time>
                  {message.role === "assistant" && message.provider && (
                    <Badge tone={message.provider === "ollama" ? "accent" : "local"}>
                      {message.provider === "ollama" ? "Ollama" : "Local retrieval"}
                    </Badge>
                  )}
                </div>
                {message.role === "assistant" ? (
                  <MarkdownLite text={message.text} />
                ) : (
                  <p className="sb-msg-text">{message.text}</p>
                )}
                {message.error && (
                  <p className="sb-inline-warning">
                    {message.error} Falling back to local excerpts; no cloud provider was used.
                  </p>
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
        <Panel title="How it answers" className="sb-rail-panel">
          <p className="sb-rail-text">
            Passages are ranked with a local BM25 index. The answer quotes those passages and links them back to the
            notes. Conversely, if evidence is missing, the assistant says so.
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
            Retrieval, ranking and citations run in this window. The optional Ollama provider only accepts loopback
            URLs; NTS never sends notes to a hosted AI service.
          </p>
        </Panel>
      </aside>
    </div>
  );
}
