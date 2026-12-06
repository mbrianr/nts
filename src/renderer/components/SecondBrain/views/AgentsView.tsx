import React from "react";
import type { SecondBrainApi } from "../../../second-brain/useSecondBrain";
import { AGENTS } from "../../../second-brain/agents";
import { timeAgo } from "../../../second-brain/ids";
import { Badge, Panel, Toggle } from "../shared";

interface Props {
  brain: SecondBrainApi;
}

export default function AgentsView({ brain }: Props) {
  const { runs, automations, settings } = brain.store;
  const policy = settings.automation;

  return (
    <div className="sb-page sb-page-wide">
      <div className="sb-subhead">
        <div>
          <span className="sb-eyebrow">Local specialists</span>
          <h2 className="sb-page-title">Agents</h2>
          <p className="sb-page-sub">
            Each profile runs deterministic checks over the index. They propose; you decide. No agent edits a note on
            its own.
          </p>
        </div>
        <div className="sb-row-actions">
          <button
            type="button"
            className="sb-btn"
            onClick={() => void brain.generatePlan()}
            disabled={!brain.index || brain.indexing}
          >
            Write model plan
          </button>
          <button
            type="button"
            className="sb-btn sb-btn-primary"
            onClick={() => void brain.runAllAgents()}
            disabled={!brain.index || brain.runningAgent !== null || brain.indexing}
          >
            {brain.runningAgent === "all" ? "Running all…" : "Run all agents"}
          </button>
        </div>
      </div>

      <div className="sb-agent-grid">
        {AGENTS.map((agent) => {
          const lastRun = runs.find((run) => run.agent === agent.id);
          const running = brain.runningAgent === agent.id || brain.runningAgent === "all";
          return (
            <article className="sb-agent-card" key={agent.id}>
              <div className="sb-agent-head">
                <span className={`sb-agent-mark sb-agent-${agent.id}`} aria-hidden="true">
                  {agent.name.slice(0, 1)}
                </span>
                <div className="sb-agent-title">
                  <h3>{agent.name}</h3>
                  <span>{agent.role}</span>
                </div>
                {lastRun && (
                  <span className="sb-agent-time" title={new Date(lastRun.finishedAt).toLocaleString()}>
                    {timeAgo(lastRun.finishedAt)}
                  </span>
                )}
              </div>
              <p className="sb-agent-desc">{agent.description}</p>
              <div className="sb-agent-foot">
                <span className="sb-agent-output">
                  {lastRun ? `${lastRun.produced} last run` : "Not run yet"}
                </span>
                <button
                  type="button"
                  className="sb-btn sb-btn-small"
                  onClick={() => void brain.runAgent(agent.id)}
                  disabled={!brain.index || running || brain.indexing}
                >
                  {running ? "Running…" : "Run"}
                </button>
              </div>
            </article>
          );
        })}
      </div>

      <div className="sb-grid-2">
        <Panel
          title="Automations"
          subtitle="Runs when this workspace is open and the index refreshes, at most every 10 minutes."
        >
          <div className="sb-automation-list">
            {automations.map((automation) => (
              <div className="sb-automation" key={automation.id}>
                <Toggle
                  checked={automation.enabled}
                  onChange={() => brain.toggleAutomation(automation.id)}
                  label={automation.name}
                  description={automation.description}
                />
                <div className="sb-automation-meta">
                  <span>{automation.lastRunAt ? `Last run ${timeAgo(automation.lastRunAt)}` : "Never run"}</span>
                  <button
                    type="button"
                    className="sb-link-btn"
                    onClick={() => void brain.runAutomation(automation.id)}
                    disabled={!brain.index || brain.runningAgent !== null}
                  >
                    Run now
                  </button>
                </div>
              </div>
            ))}
          </div>
          <div className="sb-automation-list">
            <span className="sb-eyebrow">Automatic review &amp; research</span>
            <div className="sb-automation">
              <Toggle
                checked={policy.autoTriage}
                onChange={(value) => brain.updateSettings({ automation: { ...policy, autoTriage: value } })}
                label="Auto-triage safe suggestions"
                description="Accepts tag, folder and research-brief suggestions on its own. Edits that rewrite a note body stay in the queue."
              />
            </div>
            <div className="sb-automation">
              <Toggle
                checked={policy.autoResearch}
                onChange={(value) => brain.updateSettings({ automation: { ...policy, autoResearch: value } })}
                label="Run research briefs"
                description="Runs one queued brief at a time with the configured model, at most every 10 minutes, then applies the append-only update (snapshot first) or creates a research note when the brief has no origin."
              />
            </div>
            <div className="sb-automation">
              <Toggle
                checked={policy.autoIdeas}
                onChange={(value) => brain.updateSettings({ automation: { ...policy, autoIdeas: value } })}
                label="Generate idea notes"
                description="Asks the model for new notes grounded in every note outside AI Brain. One pass every 15 minutes continues where the last one stopped, so new notes and folders join the sweep, and creates the ideas inside AI Brain."
              />
            </div>
          </div>
          <p className="sb-fineprint">
            Automations only create suggestions. Auto-triage accepts tags, folder moves and research briefs;
            automatic research applies its own append-only diffs and keeps a snapshot. Other body edits still wait
            for you.
          </p>
        </Panel>

        <Panel title="Recent runs" subtitle="Kept locally; no note content is logged.">
          {runs.length === 0 ? (
            <p className="sb-fineprint">No runs yet. Start with one agent or run all of them.</p>
          ) : (
            <div className="sb-run-list">
              {runs.slice(0, 9).map((run) => {
                const definition = AGENTS.find((agent) => agent.id === run.agent);
                return (
                  <div className="sb-run-row" key={run.id}>
                    <span className={`sb-run-status sb-run-${run.status}`} aria-hidden="true" />
                    <span className="sb-run-name">{definition?.name ?? run.agent}</span>
                    <span className="sb-run-summary">{run.error ?? run.summary}</span>
                    <span className="sb-run-time">{timeAgo(run.finishedAt)}</span>
                  </div>
                );
              })}
            </div>
          )}
          <div className="sb-run-legend">
            <Badge tone="local">Runs locally</Badge>
            <span>Agent output is deterministic for the same index.</span>
          </div>
        </Panel>
      </div>
    </div>
  );
}
