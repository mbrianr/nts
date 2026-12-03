import React, { useMemo, useRef, useState } from "react";
import type { SecondBrainApi, ImportFile } from "../../../second-brain/useSecondBrain";
import { formatBytes, formatDate } from "../../../second-brain/ids";
import { Badge, EmptyState, Modal, Panel } from "../shared";

interface Props {
  brain: SecondBrainApi;
}

const PROVIDERS = ["Freebuff", "ChatGPT", "Claude", "Cursor", "Other"];

export default function SourcesView({ brain }: Props) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [dragActive, setDragActive] = useState(false);
  const [importing, setImporting] = useState(false);
  const [query, setQuery] = useState("");
  const [inboxOnly, setInboxOnly] = useState(false);
  const [showConversation, setShowConversation] = useState(false);
  const [title, setTitle] = useState("");
  const [provider, setProvider] = useState(PROVIDERS[0]);
  const [pasted, setPasted] = useState("");
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);

  const sources = brain.store.sources;
  const inboxCount = sources.filter((source) => !source.processedAt).length;

  const visible = useMemo(() => {
    const term = query.trim().toLowerCase();
    return sources
      .filter((source) => (inboxOnly ? !source.processedAt : true))
      .filter(
        (source) =>
          !term ||
          source.title.toLowerCase().includes(term) ||
          source.origin.toLowerCase().includes(term) ||
          (source.provider ?? "").toLowerCase().includes(term),
      );
  }, [sources, query, inboxOnly]);

  const preview = sources.find((source) => source.id === previewId) ?? null;
  const deleting = sources.find((source) => source.id === deleteId) ?? null;

  const importFromFiles = async (files: FileList | File[]) => {
    const list = Array.from(files);
    if (!list.length) return;
    setImporting(true);
    try {
      const payloads: ImportFile[] = [];
      for (const file of list) {
        if (file.size > 2_000_000) continue;
        const text = await file.text();
        payloads.push({ name: file.name, text });
      }
      await brain.importFiles(payloads);
    } finally {
      setImporting(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const submitConversation = async () => {
    const ok = await brain.importConversation({ title, provider, content: pasted });
    if (!ok) return;
    setTitle("");
    setPasted("");
    setShowConversation(false);
  };

  return (
    <div className="sb-page sb-page-wide">
      <div className="sb-subhead">
        <div>
          <span className="sb-eyebrow">Provenance</span>
          <h2 className="sb-page-title">Sources</h2>
          <p className="sb-page-sub">
            Imported material is stored locally with its origin and a content hash. Notes are indexed automatically;
            imported sources are listed here.
          </p>
        </div>
        <div className="sb-row-actions">
          {inboxCount > 0 && (
            <button
              type="button"
              className="sb-btn"
              onClick={() => void brain.runAgent("importer")}
              disabled={brain.runningAgent !== null}
            >
              Analyze {inboxCount} new
            </button>
          )}
          <button type="button" className="sb-btn sb-btn-primary" onClick={() => setShowConversation((value) => !value)}>
            Paste conversation
          </button>
        </div>
      </div>

      <div className="sb-grid-2 sb-grid-2-even">
        <Panel title="Import a file" subtitle="Markdown, TXT, CSV, JSON or logs. One source per file.">
          <label
            className={`sb-dropzone${dragActive ? " is-drag" : ""}${importing ? " is-busy" : ""}`}
            onDragOver={(event) => {
              event.preventDefault();
              setDragActive(true);
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={(event) => {
              event.preventDefault();
              setDragActive(false);
              void importFromFiles(event.dataTransfer.files);
            }}
          >
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".md,.markdown,.txt,.json,.csv,.log,.yaml,.yml"
              onChange={(event) => event.target.files && void importFromFiles(event.target.files)}
            />
            <span className="sb-dropzone-icon" aria-hidden="true">
              ⇩
            </span>
            <strong>{importing ? "Importing…" : "Drop files here or click to choose"}</strong>
            <span>Secrets are redacted before storage when that setting is on. Max ~400k characters per file.</span>
          </label>
        </Panel>

        <Panel title="What gets indexed" subtitle="And what never leaves this machine">
          <ul className="sb-info-list">
            <li>
              <strong>{brain.index?.health.notes ?? 0} text notes</strong> are read from NTS on every rebuild. Drawing
              notes are skipped.
            </li>
            <li>
              <strong>{sources.length} imported source{sources.length === 1 ? "" : "s"}</strong> are stored in this
              account's local knowledge store.
            </li>
            <li>
              The index is rebuilt locally. No note or source is uploaded by this workspace.
            </li>
            <li>
              The Importer drafts a Markdown note from a source. Nothing is created until you accept the draft in
              Review.
            </li>
            <li>
              The Importer drafts a Markdown note from a source. Nothing is created until you accept the draft in
              Review.
            </li>
            <li>
              Deleting a source removes its text, citations and suggestions. Notes are never deleted from here.
            </li>
          </ul>
        </Panel>
      </div>

      {showConversation && (
        <Panel title="Paste a conversation" subtitle="Keep the interesting parts; the whole thread is stored locally.">
          <div className="sb-form sb-form-grid">
            <label>
              Title
              <input
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                placeholder="e.g. Architecture decisions — October"
              />
            </label>
            <label>
              Provider
              <select value={provider} onChange={(event) => setProvider(event.target.value)}>
                {PROVIDERS.map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </label>
            <label className="sb-span-2">
              Conversation
              <textarea
                rows={10}
                value={pasted}
                onChange={(event) => setPasted(event.target.value)}
                placeholder="Paste the thread, including decisions and open questions…"
              />
            </label>
          </div>
          <div className="sb-row-actions">
            <button type="button" className="sb-btn" onClick={() => setShowConversation(false)}>
              Cancel
            </button>
            <button
              type="button"
              className="sb-btn sb-btn-primary"
              onClick={() => void submitConversation()}
              disabled={!title.trim() || !pasted.trim()}
            >
              Import conversation
            </button>
          </div>
          <p className="sb-fineprint">
            The provider name is metadata only. NTS does not connect to, read from, or sign in to that provider.
          </p>
        </Panel>
      )}

      <Panel
        title="Imported sources"
        subtitle={`${sources.length} total · ${inboxCount} not yet analyzed`}
        actions={
          <div className="sb-filter-bar">
            <button
              type="button"
              className={`sb-filter${inboxOnly ? " is-active" : ""}`}
              onClick={() => setInboxOnly((value) => !value)}
            >
              Inbox <span>{inboxCount}</span>
            </button>
            <input
              className="sb-inline-search"
              type="search"
              placeholder="Filter sources…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
        }
      >
        {visible.length === 0 ? (
          <EmptyState
            title={sources.length === 0 ? "No imported sources" : "Nothing matches"}
            body={
              sources.length === 0
                ? "Drop a Markdown file or paste a conversation. The Importer agent will draft a knowledge note and connect it to related notes."
                : "Try a different filter, or clear the inbox filter."
            }
            action={
              sources.length === 0 ? (
                <button type="button" className="sb-btn" onClick={() => fileInputRef.current?.click()}>
                  Choose files
                </button>
              ) : undefined
            }
          />
        ) : (
          <div className="sb-table">
            <div className="sb-table-head">
              <span>Source</span>
              <span>Origin</span>
              <span>Captured</span>
              <span>Status</span>
              <span />
            </div>
            {visible.map((source) => (
              <div className="sb-table-row" key={source.id}>
                <span className="sb-table-title">
                  <span className={`sb-source-icon sb-source-${source.kind}`} aria-hidden="true">
                    {source.kind === "conversation" ? "◍" : "▤"}
                  </span>
                  <span>
                    <strong>{source.title}</strong>
                    <small>
                      {formatBytes(source.content.length * 2)} · {source.hash.slice(0, 8)}
                      {source.redactions > 0 ? ` · ${source.redactions} redacted` : ""}
                    </small>
                  </span>
                </span>
                <span className="sb-table-cell" title={source.origin}>
                  {source.origin}
                </span>
                <span className="sb-table-cell">{formatDate(source.capturedAt)}</span>
                <span>
                  {source.processedAt ? (
                    <Badge tone="neutral">{source.kind}</Badge>
                  ) : (
                    <Badge tone="warning">Inbox</Badge>
                  )}
                </span>
                <span className="sb-table-actions">
                  <button type="button" className="sb-link-btn" onClick={() => setPreviewId(source.id)}>
                    View
                  </button>
                  <button type="button" className="sb-link-btn sb-danger-link" onClick={() => setDeleteId(source.id)}>
                    Delete
                  </button>
                </span>
              </div>
            ))}
          </div>
        )}
      </Panel>

      <Modal
        open={preview !== null}
        wide
        title={preview?.title ?? "Source"}
        subtitle={preview ? `${preview.kind} · ${preview.origin}` : undefined}
        onClose={() => setPreviewId(null)}
        footer={
          <button type="button" className="sb-btn" onClick={() => setPreviewId(null)}>
            Close
          </button>
        }
      >
        {preview && (
          <>
            <dl className="sb-def-list sb-def-inline">
              <div>
                <dt>Hash</dt>
                <dd>{preview.hash}</dd>
              </div>
              <div>
                <dt>Captured</dt>
                <dd>{formatDate(preview.capturedAt)}</dd>
              </div>
              <div>
                <dt>Redactions</dt>
                <dd>{preview.redactions}</dd>
              </div>
            </dl>
            <pre className="sb-source-content">{preview.content}</pre>
          </>
        )}
      </Modal>

      <Modal
        open={deleting !== null}
        title="Remove this source?"
        subtitle={deleting?.title}
        onClose={() => setDeleteId(null)}
        footer={
          <>
            <button type="button" className="sb-btn" onClick={() => setDeleteId(null)}>
              Cancel
            </button>
            <button
              type="button"
              className="sb-btn sb-btn-danger"
              onClick={() => {
                if (deleteId) brain.removeSource(deleteId);
                setDeleteId(null);
              }}
            >
              Remove source
            </button>
          </>
        }
      >
        <p className="sb-body-text">
          The imported text, its citations and its suggestions will be deleted from the local knowledge store. Your
          notes are not modified.
        </p>
      </Modal>
    </div>
  );
}
