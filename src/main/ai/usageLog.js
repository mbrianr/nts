/** Local metadata only: no prompts, answers or keys are written here. */

const { accountSlot } = require("../knowledgeStore.js");
const { PROVIDERS } = require("./settings.js");

const SLOT_PREFIX = "ai-usage:";
const MAX_EVENTS = 200;

function slotFor(accountKey) {
  return SLOT_PREFIX + accountSlot(accountKey);
}

function dayKey(at) {
  return new Date(at).toISOString().slice(0, 10);
}

function createUsageLog({ store, now = Date.now }) {
  if (!store) throw new Error("A store is required.");

  function read(accountKey) {
    try {
      const record = store.get(slotFor(accountKey));
      return record && typeof record === "object" ? record : {};
    } catch {
      return {};
    }
  }

  function append(accountKey, entry) {
    const at = Number.isFinite(entry?.at) ? entry.at : now();
    const provider = PROVIDERS.includes(entry?.provider) ? entry.provider : "unknown";
    const event = {
      at,
      provider,
      model: typeof entry?.model === "string" ? entry.model.slice(0, 200) : "",
      outcome: entry?.outcome === "ok" ? "ok" : "error",
      ...(typeof entry?.code === "string" ? { code: entry.code.slice(0, 80) } : {}),
      ...(Number.isFinite(entry?.status) ? { status: entry.status } : {}),
      ...(Number.isFinite(entry?.durationMs) ? { durationMs: Math.round(entry.durationMs) } : {}),
      ...(typeof entry?.reason === "string" ? { reason: entry.reason.slice(0, 200) } : {}),
    };
    const record = read(accountKey);
    const events = Array.isArray(record.events) ? record.events : [];
    const days = record.days && typeof record.days === "object" ? record.days : {};
    const day = dayKey(at);
    const counts = days[day] && typeof days[day] === "object" ? days[day] : {};
    counts[provider] = (Number(counts[provider]) || 0) + 1;
    days[day] = counts;
    store.set(slotFor(accountKey), {
      version: 1,
      events: [event, ...events].slice(0, MAX_EVENTS),
      days,
      updatedAt: at,
    });
    return event;
  }

  function get(accountKey) {
    const record = read(accountKey);
    return {
      events: Array.isArray(record.events) ? record.events.slice(0, MAX_EVENTS) : [],
      days: record.days && typeof record.days === "object" ? record.days : {},
    };
  }

  function count(accountKey, provider, at = now()) {
    const record = read(accountKey);
    const counts = record.days?.[dayKey(at)];
    return Number(counts?.[provider]) || 0;
  }

  return { append, get, count };
}

module.exports = { createUsageLog };
