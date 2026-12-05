import React, { useMemo, useState } from "react";
import type { Note } from "../../../types/models";
import type { SecondBrainApi, AiSettingsPatch } from "../../../second-brain/useSecondBrain";
import {
  AI_MODEL_CATALOG,
  AI_PROVIDER_GROUP_LABEL,
  AI_PROVIDER_LABEL,
  AI_PROVIDER_ORDER,
  EMBEDDING_DIMENSION_OPTIONS,
  isFreeModel,
  OLLAMA_MODEL_CATALOG,
} from "../../../second-brain/ai";
import type { AiProviderId } from "../../../second-brain/types";
import { formatBytes, timeAgo } from "../../../second-brain/ids";
import { Badge, Modal, Panel, Toggle } from "../shared";

interface Props {
  brain: SecondBrainApi;
  notes: Note[];
  accountKey: string;
}

const PROVIDER_HELP: Record<AiProviderId, string> = {
  gemini: "Free tier: content may be used to improve Google products. No paid tier is used.",
  openrouter: "Only models ending in :free are allowed. Free limits are 20 RPM / 50 RPD.",
  ollama: "Runs on this computer. Install Ollama, then download a 1B, 3B or 8B model here.",
};

const PROVIDER_KEY_URL: Partial<Record<AiProviderId, string>> = {
  gemini: "https://aistudio.google.com/apikey",
  openrouter: "https://openrouter.ai/keys",
  ollama: "https://ollama.com/download",
};

function sameOllamaModel(left: string, right: string): boolean {
  const normalize = (value: string) => (value.endsWith(":latest") ? value.slice(0, -":latest".length) : value);
  return normalize(left) === normalize(right);
}

export default function SettingsView({ brain, notes, accountKey }: Props) {
  const [noteQuery, setNoteQuery] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);
  const [keyDrafts, setKeyDrafts] = useState<{ gemini: string; openrouter: string }>({
    gemini: "",
    openrouter: "",
  });
  const [savingKey, setSavingKey] = useState<"gemini" | "openrouter" | null>(null);
  const [manualDraft, setManualDraft] = useState("");

  const settings = brain.store.settings;
  const ai = settings.ai;
  const excluded = settings.excludeNoteIds;

  const noteList = useMemo(() => {
    const term = noteQuery.trim().toLowerCase();
    return notes
      .filter((note) => !note.deleted)
      .filter((note) => !term || (note.name || "Untitled").toLowerCase().includes(term))
      .sort((a, b) => (a.name || "").localeCompare(b.name || ""))
      .slice(0, 200);
  }, [notes, noteQuery]);

  const updateAi = (patch: AiSettingsPatch) => brain.updateSettings({ ai: patch });

  const ollamaModels = useMemo(() => {
    const options = [...OLLAMA_MODEL_CATALOG];
    const current = ai.ollama.model.trim();
    if (current && !options.some((option) => option.id === current)) {
      options.unshift({ provider: "ollama", id: current, label: current });
    }
    for (const id of brain.providerChecks.ollama.models) {
      if (!options.some((option) => sameOllamaModel(option.id, id))) {
        options.push({ provider: "ollama", id, label: id });
      }
    }
    return options;
  }, [ai.ollama.model, brain.providerChecks.ollama.models]);

  const currentModelFor = (provider: AiProviderId): string =>
    provider === "gemini"
      ? ai.gemini.model
      : provider === "openrouter"
        ? ai.openrouter.models[0] ?? ""
        : ai.ollama.model;

  const manualOptionsFor = (provider: AiProviderId) => {
    const options = provider === "ollama" ? [...ollamaModels] : [...AI_MODEL_CATALOG[provider]];
    const add = (id: string) => {
      const clean = id.trim();
      if (!clean) return;
      if (provider === "openrouter" && !isFreeModel(clean)) return;
      if (options.some((option) => (provider === "ollama" ? sameOllamaModel(option.id, clean) : option.id === clean))) {
        return;
      }
      options.push({ provider, id: clean, label: clean });
    };
    if (provider === "openrouter") {
      ai.openrouter.models.forEach(add);
    } else {
      const current = currentModelFor(provider).trim();
      add(current);
    }
    brain.providerChecks[provider].models.forEach(add);
    return options;
  };

  const sameManualModel = (provider: AiProviderId, left: string, right: string) =>
    provider === "ollama" ? sameOllamaModel(left, right) : left === right;

  const addManualModel = (value: string) => {
    const separator = value.indexOf("::");
    if (separator < 0) return;
    const provider = value.slice(0, separator) as AiProviderId;
    const model = value.slice(separator + 2).trim();
    if (!AI_PROVIDER_ORDER.includes(provider) || !model) return;
    if (provider === "openrouter" && !isFreeModel(model)) return;
    if (ai.manualModels.some((entry) => entry.provider === provider && sameManualModel(provider, entry.model, model))) {
      setManualDraft("");
      return;
    }
    updateAi({ manualModels: [...ai.manualModels, { provider, model }] });
    setManualDraft("");
  };

  const moveManualModel = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= ai.manualModels.length) return;
    const next = [...ai.manualModels];
    [next[index], next[target]] = [next[target], next[index]];
    updateAi({ manualModels: next });
  };

  const removeManualModel = (index: number) => {
    updateAi({ manualModels: ai.manualModels.filter((_, position) => position !== index) });
  };

  const renderOllamaDownload = (model: string) => {
    const progress = brain.ollamaPull?.model === model ? brain.ollamaPull : null;
    const running = progress?.state === "running" || progress?.state === "canceling";
    const installed = brain.providerChecks.ollama.models.some((name) => sameOllamaModel(name, model));
    const percent =
      progress?.total && progress.total > 0
        ? Math.min(100, Math.round(((progress.completed ?? 0) / progress.total) * 100))
        : null;
    return (
      <div className="sb-ai-download">
        <div className="sb-row-actions">
          <button
            type="button"
            className="sb-btn sb-btn-small"
            onClick={() => void brain.pullOllamaModel(model)}
            disabled={running || !model}
          >
            {running ? "Downloading…" : installed ? "Re-download model" : "Download model"}
          </button>
          {installed && <Badge tone="success">Installed</Badge>}
          <button
            type="button"
            className="sb-link-btn"
            onClick={() => void window.api.openExternal("https://ollama.com/download")}
          >
            Install Ollama
          </button>
          {running && (
            <button type="button" className="sb-link-btn" onClick={() => void brain.cancelOllamaPull()}>
              Cancel
            </button>
          )}
        </div>
        {progress && (
          <div className="sb-ai-download-progress">
            <span>
              {progress.status || "Working…"}
              {percent !== null ? ` · ${percent}%` : ""}
            </span>
            {percent !== null && <progress value={progress.completed ?? 0} max={progress.total} />}
            {progress.state === "error" && <span className="sb-inline-warning">{progress.error}</span>}
            {progress.state === "canceled" && <span className="sb-fineprint">Download cancelled.</span>}
          </div>
        )}
        <span className="sb-fineprint">
          {installed
            ? "Installed locally. The model runs on this PC."
            : "Ollama must be installed and running. The model downloads only when you click."}
        </span>
      </div>
    );
  };

  const saveKey = async (provider: "gemini" | "openrouter") => {
    if (!keyDrafts[provider].trim()) return;
    setSavingKey(provider);
    const ok = await brain.saveAiKey(provider, keyDrafts[provider]);
    setSavingKey(null);
    if (ok) setKeyDrafts((previous) => ({ ...previous, [provider]: "" }));
  };

  const clearKey = async (provider: "gemini" | "openrouter") => {
    await brain.clearAiKey(provider);
    setKeyDrafts((previous) => ({ ...previous, [provider]: "" }));
  };

  const testProvider = (provider: AiProviderId) => void brain.checkProvider(provider);
  const refreshModels = (provider: AiProviderId) => void brain.refreshModels(provider);

  return (
    <div className="sb-page sb-page-wide">
      <div className="sb-subhead">
        <div>
          <span className="sb-eyebrow">Workspace settings</span>
          <h2 className="sb-page-title">AI providers & privacy</h2>
          <p className="sb-page-sub">
            Signed in as {accountKey}. Keys stay in the main process, encrypted with the operating system. The
            renderer only learns whether a key exists.
          </p>
        </div>
      </div>

      <Panel
        title="AI providers"
        subtitle="Gemini, OpenRouter and local models (Ollama). Automatic mode walks the free/local catalog; manual mode follows your ordered list."
      >
        <div className="sb-form sb-form-grid">
          <label>
            Mode
            <select
              value={ai.mode}
              onChange={(event) => updateAi({ mode: event.target.value === "manual" ? "manual" : "auto" })}
            >
              <option value="auto">Automatic fallback</option>
              <option value="manual">Manual model list</option>
            </select>
          </label>
          <label>
            Daily request guard
            <input
              type="number"
              min={0}
              max={1000}
              value={ai.dailyRequestLimit}
              onChange={(event) => updateAi({ dailyRequestLimit: Number(event.target.value) })}
            />
          </label>
        </div>

        <div className="sb-ai-toggles">
          <Toggle
            checked={ai.fallback}
            onChange={(value) => updateAi({ fallback: value })}
            label="Automatic fallback"
            description="Automatic mode tries the next model/provider. Manual mode always follows the list below."
          />
          <Toggle
            checked={ai.allowCloud}
            onChange={(value) => updateAi({ allowCloud: value })}
            label="Allow cloud providers"
            description="Required for Gemini and OpenRouter. Ollama works without this."
          />
          <Toggle
            checked={ai.embeddings.enabled}
            onChange={(value) =>
              updateAi({ embeddings: { ...ai.embeddings, enabled: value } })
            }
            label="Gemini vectors for search"
            description="Optional: sends note titles and bodies to Google to embed them. Off by default."
          />
        </div>

        <div className="sb-manual-model">
          <div className="sb-manual-head">
            <span className="sb-eyebrow">Gemini embeddings · optional</span>
            <label className="sb-fineprint">
              Dimensions{" "}
              <select
                value={ai.embeddings.dimensions}
                disabled={!ai.embeddings.enabled}
                onChange={(event) =>
                  updateAi({
                    embeddings: { ...ai.embeddings, dimensions: Number(event.target.value) },
                  })
                }
              >
                {EMBEDDING_DIMENSION_OPTIONS.map((size) => (
                  <option key={size} value={size}>
                    {size}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <p className="sb-fineprint">
            Privacy: with this on, every indexed note title and body is sent to Google with your Gemini key so it
            can return a vector. On the free tier Google may use that content to improve its products, and human
            reviewers may read it. Vectors are cached locally by content hash, so an unchanged note is never sent
            twice; changing the dimensions starts a fresh vector space. If Gemini fails or you turn this off,
            search falls back to the local hashed vectors and nothing leaves the machine.
          </p>
          <p className="sb-fineprint">
            {brain.embeddingStatus.state === "running"
              ? `Embedding notes · ${brain.embeddingStatus.done ?? 0}/${brain.embeddingStatus.total ?? 0}${brain.embeddingStatus.cached ? ` · ${brain.embeddingStatus.cached} cached` : ""}`
              : brain.embeddingStatus.state === "ready"
                ? `Gemini vectors ready · ${brain.embeddingStatus.model ?? ""}${brain.embeddingStatus.cached ? ` · ${brain.embeddingStatus.cached} cached` : ""}`
                : brain.embeddingStatus.state === "error"
                  ? `Gemini vectors unavailable · ${brain.embeddingStatus.error ?? "unknown error"} · using local vectors`
                  : brain.embeddingStatus.state === "disabled"
                    ? "Using local hashed vectors; no note text leaves this computer."
                    : "Waiting for the index."}
          </p>
        </div>

        <div className="sb-ai-order">
          <span className="sb-eyebrow">Effective order</span>
          <strong>
            {ai.mode === "manual"
              ? `Manual list · ${ai.manualModels.length} model${ai.manualModels.length === 1 ? "" : "s"}`
              : "Gemini → OpenRouter free → Ollama installed"}
          </strong>
          <span className="sb-fineprint">
            {ai.mode === "manual"
              ? "Tried from top to bottom; disabled providers, missing keys and cloud consent still apply."
              : "Uses the Gemini models from your manual list (or the default), then up to 6 OpenRouter models from the live free catalog, then up to 5 installed Ollama models. Paid OpenRouter models are never called."}
          </span>
          {brain.lastAi && (
            <span className="sb-fineprint">
              Last request: {AI_PROVIDER_LABEL[brain.lastAi.provider]}
              {brain.lastAi.model ? ` · ${brain.lastAi.model}` : ""} · {timeAgo(brain.lastAi.at)}
              {brain.lastAi.fallback ? ` · ${brain.lastAi.fallback}` : ""}
            </span>
          )}
        </div>

        {ai.mode === "manual" && (
          <div className="sb-manual-model">
            <div className="sb-manual-head">
              <span className="sb-eyebrow">Manual model order</span>
              <span className="sb-fineprint">Top to bottom</span>
            </div>
            {ai.manualModels.length === 0 ? (
              <p className="sb-fineprint">Add at least one model below. Manual mode never adds models by itself.</p>
            ) : (
              <ol className="sb-manual-list">
                {ai.manualModels.map((entry, index) => (
                  <li className="sb-manual-row" key={`${entry.provider}::${entry.model}`}>
                    <span className="sb-manual-index">{index + 1}</span>
                    <div className="sb-manual-meta">
                      <strong>{AI_PROVIDER_LABEL[entry.provider]}</strong>
                      <span>{entry.model}</span>
                    </div>
                    <div className="sb-row-actions">
                      <button
                        type="button"
                        className="sb-btn sb-btn-small"
                        aria-label={`Move ${entry.model} up`}
                        disabled={index === 0}
                        onClick={() => moveManualModel(index, -1)}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="sb-btn sb-btn-small"
                        aria-label={`Move ${entry.model} down`}
                        disabled={index === ai.manualModels.length - 1}
                        onClick={() => moveManualModel(index, 1)}
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        className="sb-btn sb-btn-small"
                        aria-label={`Remove ${entry.model}`}
                        onClick={() => removeManualModel(index)}
                      >
                        Remove
                      </button>
                    </div>
                    {entry.provider === "ollama" && renderOllamaDownload(entry.model)}
                  </li>
                ))}
              </ol>
            )}
            <label>
              Add model
              <select value={manualDraft} onChange={(event) => addManualModel(event.target.value)}>
                <option value="">Choose a model…</option>
                {AI_PROVIDER_ORDER.map((provider) => (
                  <optgroup key={provider} label={AI_PROVIDER_GROUP_LABEL[provider]}>
                    {manualOptionsFor(provider).map((option) => (
                      <option key={`${provider}::${option.id}`} value={`${provider}::${option.id}`}>
                        {option.label}
                        {option.size ? ` · ${option.size}` : ""}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </label>
            <p className="sb-fineprint">
              Manual mode tries only these models, in this order. In automatic mode, the Gemini entries here are tried
              first. Gemini and OpenRouter use their free tiers; paid OpenRouter models are blocked. Local models can be
              downloaded from their row.
            </p>
          </div>
        )}

        <div className="sb-ai-grid">
          {AI_PROVIDER_ORDER.map((provider) => {
            const config = ai[provider];
            const check = brain.providerChecks[provider];
            const hasKey = provider === "ollama" ? true : brain.aiKeys[provider];
            const isCloud = provider !== "ollama";
            return (
              <section className="sb-ai-card" key={provider}>
                <div className="sb-ai-card-head">
                  <div>
                    <h3>{AI_PROVIDER_LABEL[provider]}</h3>
                    <span className="sb-fineprint">{PROVIDER_HELP[provider]}</span>
                  </div>
                  <Badge tone={config.enabled ? (hasKey || !isCloud ? "success" : "warning") : "muted"}>
                    {config.enabled ? (hasKey || !isCloud ? "Enabled" : "Key needed") : "Disabled"}
                  </Badge>
                </div>

                <Toggle
                  checked={config.enabled}
                  onChange={(value) => updateAi({ [provider]: { enabled: value } } as AiSettingsPatch)}
                  label={`Enable ${AI_PROVIDER_LABEL[provider]}`}
                  description={isCloud ? "Only used when cloud providers are allowed." : "Uses the loopback server."}
                />

                {provider === "ollama" && (
                  <div className="sb-form sb-form-grid">
                    <label>
                      Endpoint
                      <input
                        value={ai.ollama.url}
                        onChange={(event) => updateAi({ ollama: { url: event.target.value } })}
                        placeholder="http://127.0.0.1:11434"
                        spellCheck={false}
                      />
                    </label>
                    <label>
                      Model
                      <select
                        value={ai.ollama.model}
                        onChange={(event) => updateAi({ ollama: { model: event.target.value } })}
                      >
                        {ollamaModels.map((option) => (
                          <option key={option.id} value={option.id}>
                            {option.label}
                            {option.size ? ` · ${option.size}` : ""}
                          </option>
                        ))}
                      </select>
                    </label>
                    <div className="sb-ollama-catalog-note">
                      <span className="sb-fineprint">
                        Catalog: 1B for low-RAM PCs, 3B balanced, 8B better quality. Automatic mode tries all installed
                        models (this one first, up to 5); downloads use the loopback Ollama server and never leave this
                        computer.
                      </span>
                      {renderOllamaDownload(ai.ollama.model)}
                    </div>
                  </div>
                )}

                {isCloud && (
                  <div className="sb-key-box">
                    <span className="sb-eyebrow">
                      API key ·{" "}
                      {brain.aiKeys[provider as "gemini" | "openrouter"] ? "saved" : "not set"}
                    </span>
                    <input
                      type="password"
                      value={keyDrafts[provider as "gemini" | "openrouter"]}
                      onChange={(event) =>
                        setKeyDrafts((previous) => ({
                          ...previous,
                          [provider]: event.target.value,
                        }))
                      }
                      placeholder={
                        brain.aiKeys[provider as "gemini" | "openrouter"]
                          ? "Replace key…"
                          : "Paste the API key…"
                      }
                      autoComplete="off"
                      spellCheck={false}
                    />
                    <div className="sb-row-actions">
                      <button
                        type="button"
                        className="sb-btn sb-btn-small"
                        onClick={() => void saveKey(provider as "gemini" | "openrouter")}
                        disabled={
                          !keyDrafts[provider as "gemini" | "openrouter"].trim() || savingKey === provider
                        }
                      >
                        {savingKey === provider ? "Saving…" : "Save key"}
                      </button>
                      <button
                        type="button"
                        className="sb-btn sb-btn-small"
                        onClick={() => void clearKey(provider as "gemini" | "openrouter")}
                        disabled={!brain.aiKeys[provider as "gemini" | "openrouter"]}
                      >
                        Clear
                      </button>
                    </div>
                  </div>
                )}

                <div className="sb-row-actions">
                  <button
                    type="button"
                    className="sb-btn sb-btn-small"
                    onClick={() => testProvider(provider)}
                    disabled={check.state === "checking"}
                  >
                    {check.state === "checking" ? "Checking…" : "Test connection"}
                  </button>
                  <button
                    type="button"
                    className="sb-btn sb-btn-small"
                    onClick={() => refreshModels(provider)}
                    disabled={check.state === "checking"}
                  >
                    Refresh models
                  </button>
                  {PROVIDER_KEY_URL[provider] && (
                    <button
                      type="button"
                      className="sb-link-btn"
                      onClick={() => void window.api.openExternal(PROVIDER_KEY_URL[provider] as string)}
                    >
                      {provider === "ollama" ? "Install Ollama" : "Get a key"}
                    </button>
                  )}
                </div>

                {check.state === "ok" && (
                  <p className="sb-fineprint">
                    Reachable in {check.latencyMs ?? "?"} ms
                    {check.models.length ? ` · ${check.models.length} models` : ""}
                    {check.configured === false ? " · the configured model was not listed" : ""}
                  </p>
                )}
                {check.state === "error" && check.error && <p className="sb-inline-warning">{check.error}</p>}
              </section>
            );
          })}
        </div>

        <p className="sb-fineprint">
          Only the retrieved passages and the conversation turns are sent. NTS never sends your whole knowledge base,
          and it does not use a provider you have not enabled. If all providers fail, the local extractive answer is
          shown and the error is kept in the message.
        </p>
      </Panel>

      <Panel
        title="AI Brain folder"
        subtitle="Where the notes the AI writes are created, and which folder it reads for ideas."
      >
        <Toggle
          checked={settings.aiBrain.enabled}
          onChange={(value) =>
            brain.updateSettings({ aiBrain: { ...settings.aiBrain, enabled: value } })
          }
          label={`Keep AI output inside “${settings.aiBrain.rootFolder || "AI Brain"}”`}
          description="Accepted drafts, idea notes and research notes are created in this folder tree instead of the inbox."
        />
        <div className="sb-form sb-form-grid">
          <label>
            Root folder
            <input
              value={settings.aiBrain.rootFolder}
              maxLength={80}
              onChange={(event) =>
                brain.updateSettings({
                  aiBrain: { ...settings.aiBrain, rootFolder: event.target.value },
                })
              }
            />
          </label>
          <label>
            Folder to review
            <input
              value={settings.aiBrain.reviewFolder}
              maxLength={80}
              placeholder="project"
              onChange={(event) =>
                brain.updateSettings({
                  aiBrain: { ...settings.aiBrain, reviewFolder: event.target.value },
                })
              }
            />
          </label>
          <label>
            Ideas per run
            <input
              type="number"
              min={1}
              max={10}
              value={settings.aiBrain.maxIdeas}
              onChange={(event) =>
                brain.updateSettings({
                  aiBrain: {
                    ...settings.aiBrain,
                    maxIdeas: Math.max(1, Math.min(10, Number(event.target.value) || 1)),
                  },
                })
              }
            />
          </label>
        </div>
        <div className="sb-row-actions">
          <button
            type="button"
            className="sb-btn sb-btn-primary"
            onClick={() => void brain.generateIdeas()}
            disabled={!brain.index || brain.generatingIdeas || brain.indexing}
          >
            {brain.generatingIdeas ? "Thinking…" : "Generate ideas"}
          </button>
        </div>
        <p className="sb-fineprint">
          Reads up to 24 notes whose folder path contains “{settings.aiBrain.reviewFolder || "*"}” (the whole vault
          when that field is empty), quotes them as data and asks the provider for grounded ideas. They arrive as
          drafts in Review; accepting one creates the note inside “{settings.aiBrain.rootFolder || "AI Brain"}/Ideas”.
          This pass never edits, moves or deletes a note.
        </p>
      </Panel>

      <div className="sb-grid-2 sb-grid-2-even">
        <Panel title="Privacy & scope" subtitle="What the engine is allowed to read.">
          <Toggle
            checked={settings.redactSecrets}
            onChange={(value) => brain.updateSettings({ redactSecrets: value })}
            label="Redact secrets on import"
            description="Replaces private keys, API tokens, JWTs, auth headers and connection strings before storage."
          />
          <p className="sb-fineprint">
            Redaction is pattern-based and cannot catch every secret. Review a source before importing it if it may
            contain credentials.
          </p>

          <div className="sb-exclusion-head">
            <h3>Excluded notes</h3>
            <span>{excluded.length} excluded</span>
          </div>
          <p className="sb-fineprint">
            Excluded notes stay in NTS untouched. They are skipped by the index and never appear in retrieval or
            prompts.
          </p>
          <input
            type="search"
            className="sb-inline-search sb-full-search"
            placeholder="Search notes to exclude…"
            value={noteQuery}
            onChange={(event) => setNoteQuery(event.target.value)}
          />
          <div className="sb-exclusion-list">
            {noteList.length === 0 ? (
              <p className="sb-fineprint">No notes match.</p>
            ) : (
              noteList.map((note) => (
                <label className="sb-exclusion-row" key={note.id}>
                  <input
                    type="checkbox"
                    checked={brain.noteExcluded(note.id)}
                    onChange={() => brain.toggleNoteExclusion(note.id)}
                  />
                  <span>{note.name || "Untitled"}</span>
                  <small>{note.tags?.[0] ? `#${note.tags[0]}` : ""}</small>
                </label>
              ))
            )}
          </div>
          {notes.filter((note) => !note.deleted).length > 200 && (
            <p className="sb-fineprint">Showing the first 200 notes. Use search to find a specific one.</p>
          )}
        </Panel>

        <Panel title="Knowledge store" subtitle="Local data for this account.">
          <dl className="sb-def-list sb-def-inline">
            <div>
              <dt>Stored</dt>
              <dd>{formatBytes(brain.storage.bytes)}</dd>
            </div>
            <div>
              <dt>Sources</dt>
              <dd>{brain.store.sources.length}</dd>
            </div>
            <div>
              <dt>Suggestions</dt>
              <dd>{brain.store.suggestions.length}</dd>
            </div>
            <div>
              <dt>Index built</dt>
              <dd>{brain.index ? timeAgo(brain.index.builtAt) : "—"}</dd>
            </div>
          </dl>
          {brain.storage.error && <p className="sb-inline-warning">{brain.storage.error}</p>}
          <div className="sb-row-actions">
            <button type="button" className="sb-btn" onClick={brain.rebuild} disabled={brain.indexing}>
              {brain.indexing ? "Rebuilding…" : "Rebuild index"}
            </button>
            <button type="button" className="sb-btn" onClick={brain.exportSnapshot}>
              Export snapshot
            </button>
            <button type="button" className="sb-btn sb-btn-danger" onClick={() => setConfirmClear(true)}>
              Clear AI data
            </button>
          </div>
          <p className="sb-fineprint">
            Clearing removes imported sources, review decisions, research briefs, snapshots and the assistant history
            for this account. Notes and API keys are not touched. The workspace keeps its data in encrypted,
            account-scoped storage protected by the operating system.
          </p>
        </Panel>
      </div>

      <Panel title="How the local engine works" subtitle="Deterministic by default">
        <div className="sb-engine-grid">
          <div>
            <h4>Retrieval</h4>
            <p>
              BM25F over weighted title, tags and body fields, combined with local hashed subword embeddings. Queries
              are accent-folded and plural-folded for Spanish and English. Vectors are built in this window, with no
              model download and no API cost; this is not a neural model, so synonyms are not understood. If you turn
              on Gemini vectors above, the semantic half uses those embeddings instead, and the index records which
              space it holds so the two are never mixed.
            </p>
          </div>
          <div>
            <h4>Review</h4>
            <p>
              Near-duplicates are verified with word shingles and Jaccard overlap. Gaps come from dangling links,
              stubs and unresolved questions; freshness from cited years and versions.
            </p>
          </div>
          <div>
            <h4>Concepts</h4>
            <p>
              RAKE-style phrase scoring plus a small technology lexicon. Tags and notebooks become project concepts so
              the map keeps their context.
            </p>
          </div>
          <div>
            <h4>What needs a model</h4>
            <p>
              Writing new prose and judging meaning are model work. Configure Gemini, OpenRouter or Ollama above; without
              them, NTS only quotes your own sentences and never invents an answer.
            </p>
          </div>
        </div>
      </Panel>

      <Modal
        open={confirmClear}
        title="Clear local AI data?"
        subtitle="Notes, folders and API keys are not affected."
        onClose={() => setConfirmClear(false)}
        footer={
          <>
            <button type="button" className="sb-btn" onClick={() => setConfirmClear(false)}>
              Cancel
            </button>
            <button
              type="button"
              className="sb-btn sb-btn-danger"
              onClick={() => {
                brain.clearKnowledgeData();
                setConfirmClear(false);
              }}
            >
              Clear data
            </button>
          </>
        }
      >
        <p className="sb-body-text">
          This deletes imported sources, suggestions, research briefs, note snapshots, automation history and the
          assistant conversation for <strong>{accountKey}</strong>. It keeps your provider settings, API keys and agent
          toggles.
        </p>
      </Modal>
    </div>
  );
}
