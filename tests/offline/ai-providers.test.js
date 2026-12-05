const { test } = require("node:test");
const assert = require("node:assert/strict");

const { createProviderManager } = require("../../src/main/ai/providerManager.js");
const { normalizeAiSettings, isFreeModel } = require("../../src/main/ai/settings.js");
const { AiError } = require("../../src/main/ai/errors.js");
const gemini = require("../../src/main/ai/providers/gemini.js");
const openrouter = require("../../src/main/ai/providers/openrouter.js");
const ollama = require("../../src/main/ai/providers/ollama.js");

function settings(overrides = {}) {
  return normalizeAiSettings({
    mode: "auto",
    fallback: true,
    allowCloud: true,
    dailyRequestLimit: 30,
    gemini: { enabled: true, model: "gemini-3.8-flash" },
    openrouter: { enabled: true, models: ["google/gemma-4-26b-a4b-it:free"] },
    ollama: { enabled: false, url: "http://127.0.0.1:11434", model: "llama3.2" },
    ...overrides,
  });
}

function fakeProvider(id, chat) {
  return {
    id,
    chat,
    test: async () => ({ ok: true, models: [], configured: true }),
    listModels: async () => [],
  };
}

function buildManager(providers, { keys = {}, counts = {} } = {}) {
  const events = [];
  const keyStore = {
    getKey(accountKey, provider) {
      return keys[provider] || "";
    },
  };
  const usageLog = {
    count(accountKey, provider) {
      return counts[provider] || 0;
    },
    append(accountKey, event) {
      events.push(event);
    },
  };
  return {
    manager: createProviderManager({ providers, keyStore, usageLog }),
    events,
  };
}

function jsonResponse(data, status = 200, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => headers[String(name).toLowerCase()] || null },
    text: async () => JSON.stringify(data),
  };
}

function streamResponse(chunks, status = 200) {
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    body,
    text: async () => "",
  };
}

function stubFetch(handler) {
  const original = global.fetch;
  const calls = [];
  global.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init || {});
  };
  return {
    calls,
    restore() {
      global.fetch = original;
    },
  };
}

test("Gemini answers first and the manager records the provider", async () => {
  let openrouterCalls = 0;
  const { manager, events } = buildManager(
    {
      gemini: fakeProvider("gemini", async () => ({ text: "from gemini", model: "gemini-3.8-flash" })),
      openrouter: fakeProvider("openrouter", async () => {
        openrouterCalls += 1;
        return { text: "from openrouter", model: "free" };
      }),
      ollama: fakeProvider("ollama", async () => ({ text: "from ollama", model: "llama3.2" })),
    },
    { keys: { gemini: "gemini-key" } },
  );

  const result = await manager.chat({
    accountKey: "account",
    messages: [{ role: "user", content: "hello" }],
    settings: settings(),
  });

  assert.equal(result.ok, true);
  assert.equal(result.provider, "gemini");
  assert.equal(result.model, "gemini-3.8-flash");
  assert.equal(result.text, "from gemini");
  assert.equal(openrouterCalls, 0);
  assert.equal(events.length, 1);
  assert.equal(events[0].provider, "gemini");
  assert.equal(events[0].outcome, "ok");
});

test("a recoverable Gemini failure falls back to OpenRouter", async () => {
  const { manager } = buildManager(
    {
      gemini: fakeProvider("gemini", async () => {
        throw new AiError("Gemini is busy.", { code: "GEMINI_429", kind: "rate_limit", status: 429 });
      }),
      openrouter: fakeProvider("openrouter", async () => ({ text: "from openrouter", model: "free-model" })),
      ollama: fakeProvider("ollama", async () => ({ text: "from ollama", model: "llama3.2" })),
    },
    { keys: { gemini: "gemini-key", openrouter: "openrouter-key" } },
  );

  const result = await manager.chat({
    accountKey: "account",
    messages: [{ role: "user", content: "hello" }],
    settings: settings(),
  });

  assert.equal(result.provider, "openrouter");
  assert.equal(result.text, "from openrouter");
  assert.equal(result.attempts.length, 1);
  assert.equal(result.attempts[0].provider, "gemini");
  assert.equal(result.attempts[0].outcome, "error");
  assert.equal(result.attempts[0].status, 429);
});

test("a missing OpenRouter key is skipped and Ollama can answer", async () => {
  const { manager } = buildManager(
    {
      gemini: fakeProvider("gemini", async () => ({ text: "gemini", model: "g" })),
      openrouter: fakeProvider("openrouter", async () => ({ text: "openrouter", model: "o" })),
      ollama: fakeProvider("ollama", async () => ({ text: "from ollama", model: "llama3.2" })),
    },
    { keys: { gemini: "" } },
  );

  const result = await manager.chat({
    accountKey: "account",
    messages: [{ role: "user", content: "hello" }],
    settings: settings({
      gemini: { enabled: false, model: "gemini-3.8-flash" },
      ollama: { enabled: true, url: "http://127.0.0.1:11434", model: "llama3.2" },
    }),
  });

  assert.equal(result.provider, "ollama");
  assert.deepEqual(
    result.attempts.map((attempt) => [attempt.provider, attempt.outcome]),
    [
      ["gemini", "disabled"],
      ["openrouter", "no_key"],
    ],
  );
});

test("fallback preserves the same messages and runs providers sequentially", async () => {
  const seen = [];
  const messages = [{ role: "user", content: "the same context" }];
  const { manager } = buildManager(
    {
      gemini: fakeProvider("gemini", async ({ messages: received }) => {
        seen.push(["gemini", received]);
        await new Promise((resolve) => setTimeout(resolve, 5));
        throw new AiError("Gemini timed out.", { kind: "timeout" });
      }),
      openrouter: fakeProvider("openrouter", async ({ messages: received }) => {
        seen.push(["openrouter", received]);
        return { text: "from openrouter", model: "free" };
      }),
      ollama: fakeProvider("ollama", async ({ messages: received }) => {
        seen.push(["ollama", received]);
        return { text: "from ollama", model: "llama3.2" };
      }),
    },
    { keys: { gemini: "gemini-key", openrouter: "openrouter-key" } },
  );

  const result = await manager.chat({
    accountKey: "account",
    messages,
    settings: settings(),
  });

  assert.equal(result.provider, "openrouter");
  assert.deepEqual(
    seen.map(([provider]) => provider),
    ["gemini", "openrouter"],
  );
  assert.deepEqual(seen[1][1], seen[0][1]);
  assert.deepEqual(seen[1][1], messages);
});

test("cloud providers are never called without explicit consent", async () => {
  let cloudCalls = 0;
  const { manager } = buildManager(
    {
      gemini: fakeProvider("gemini", async () => {
        cloudCalls += 1;
        return { text: "gemini", model: "g" };
      }),
      openrouter: fakeProvider("openrouter", async () => {
        cloudCalls += 1;
        return { text: "openrouter", model: "o" };
      }),
      ollama: fakeProvider("ollama", async () => ({ text: "from ollama", model: "llama3.2" })),
    },
    { keys: { gemini: "gemini-key", openrouter: "openrouter-key" } },
  );

  const result = await manager.chat({
    accountKey: "account",
    messages: [{ role: "user", content: "hello" }],
    settings: settings({
      allowCloud: false,
      ollama: { enabled: true, url: "http://127.0.0.1:11434", model: "llama3.2" },
    }),
  });

  assert.equal(result.provider, "ollama");
  assert.equal(cloudCalls, 0);
  assert.deepEqual(
    result.attempts.map((attempt) => attempt.outcome),
    ["cloud_disabled", "cloud_disabled"],
  );

  await assert.rejects(
    () =>
      manager.chat({
        accountKey: "account",
        messages: [{ role: "user", content: "hello" }],
        settings: settings({
          allowCloud: false,
          ollama: { enabled: false, url: "http://127.0.0.1:11434", model: "llama3.2" },
        }),
      }),
    /No AI provider is configured/,
  );
  assert.equal(cloudCalls, 0);
});

test("a manual list with one model does not fall back", async () => {
  let openrouterCalls = 0;
  const { manager } = buildManager(
    {
      gemini: fakeProvider("gemini", async () => {
        throw new AiError("Gemini is busy.", { kind: "rate_limit", status: 429 });
      }),
      openrouter: fakeProvider("openrouter", async () => {
        openrouterCalls += 1;
        return { text: "openrouter", model: "o" };
      }),
      ollama: fakeProvider("ollama", async () => ({ text: "ollama", model: "l" })),
    },
    { keys: { gemini: "gemini-key", openrouter: "openrouter-key" } },
  );

  await assert.rejects(
    () =>
      manager.chat({
        accountKey: "account",
        messages: [{ role: "user", content: "hello" }],
        settings: settings({
          mode: "manual",
          manualModels: [{ provider: "gemini", model: "gemini-3.8-flash" }],
        }),
      }),
    /Gemini is busy/,
  );
  assert.equal(openrouterCalls, 0);
});

test("manual mode follows the ordered model list across providers", async () => {
  const seen = [];
  const { manager } = buildManager(
    {
      gemini: fakeProvider("gemini", async () => {
        throw new AiError("Gemini is busy.", { kind: "rate_limit", status: 429 });
      }),
      openrouter: fakeProvider("openrouter", async ({ model }) => {
        seen.push(model);
        return { text: "from chosen OpenRouter model", model };
      }),
      ollama: fakeProvider("ollama", async ({ model }) => ({ text: "from ollama", model })),
    },
    { keys: { gemini: "gemini-key", openrouter: "openrouter-key" } },
  );

  const result = await manager.chat({
    accountKey: "account",
    messages: [{ role: "user", content: "hello" }],
    settings: settings({
      mode: "manual",
      manualModels: [
        { provider: "gemini", model: "gemini-3.8-flash" },
        { provider: "openrouter", model: "google/gemma-4-31b-it:free" },
      ],
    }),
  });

  assert.equal(result.provider, "openrouter");
  assert.equal(result.model, "google/gemma-4-31b-it:free");
  assert.deepEqual(seen, ["google/gemma-4-31b-it:free"]);
});

test("automatic mode uses the live free catalog instead of a preferred list", async () => {
  const seen = [];
  const { manager } = buildManager(
    {
      gemini: fakeProvider("gemini", async () => ({ text: "gemini", model: "g" })),
      openrouter: {
        ...fakeProvider("openrouter", async ({ model }) => {
          seen.push(model);
          if (model !== "catalog/new:free") {
            throw new AiError("Model unavailable.", { kind: "model_unavailable", status: 404 });
          }
          return { text: "from the catalog", model };
        }),
        listModels: async () => ["catalog/first:free", "catalog/new:free", "paid/model"],
      },
      ollama: fakeProvider("ollama", async () => ({ text: "ollama", model: "l" })),
    },
    { keys: { gemini: "gemini-key", openrouter: "openrouter-key" } },
  );

  const result = await manager.chat({
    accountKey: "account",
    messages: [{ role: "user", content: "hello" }],
    settings: settings({
      gemini: { enabled: false, model: "gemini-3.8-flash" },
      openrouter: { enabled: true, models: ["preferred:free"] },
      ollama: { enabled: false, url: "http://127.0.0.1:11434", model: "llama3.2" },
    }),
  });

  assert.equal(result.provider, "openrouter");
  assert.equal(result.model, "catalog/new:free");
  assert.deepEqual(seen, ["catalog/first:free", "catalog/new:free"]);
  assert.ok(!seen.includes("preferred:free"));
  assert.ok(!seen.includes("paid/model"));
});

test("automatic mode tries installed Ollama models in order", async () => {
  const seen = [];
  const { manager } = buildManager(
    {
      gemini: fakeProvider("gemini", async () => ({ text: "gemini", model: "g" })),
      openrouter: fakeProvider("openrouter", async () => ({ text: "openrouter", model: "o" })),
      ollama: {
        ...fakeProvider("ollama", async ({ model }) => {
          seen.push(model);
          if (model !== "llama3.2:1b") {
            throw new AiError("Model unavailable.", { kind: "model_unavailable", status: 404 });
          }
          return { text: "from local", model };
        }),
        listModels: async () => ["llama3.2:1b", "llama3.1:8b"],
      },
    },
    { keys: {} },
  );

  const result = await manager.chat({
    accountKey: "account",
    messages: [{ role: "user", content: "hello" }],
    settings: settings({
      gemini: { enabled: false, model: "gemini-3.8-flash" },
      openrouter: { enabled: false, models: ["free/model:free"] },
      ollama: { enabled: true, url: "http://127.0.0.1:11434", model: "llama3.2" },
    }),
  });

  assert.equal(result.provider, "ollama");
  assert.equal(result.model, "llama3.2:1b");
  assert.deepEqual(seen, ["llama3.2", "llama3.2:1b"]);
});

test("an invalid request is not retried with another provider", async () => {
  let openrouterCalls = 0;
  const { manager } = buildManager(
    {
      gemini: fakeProvider("gemini", async () => {
        throw new AiError("Bad input.", { kind: "invalid_request", status: 400 });
      }),
      openrouter: fakeProvider("openrouter", async () => {
        openrouterCalls += 1;
        return { text: "openrouter", model: "o" };
      }),
      ollama: fakeProvider("ollama", async () => ({ text: "ollama", model: "l" })),
    },
    { keys: { gemini: "gemini-key", openrouter: "openrouter-key" } },
  );

  await assert.rejects(
    () =>
      manager.chat({
        accountKey: "account",
        messages: [{ role: "user", content: "hello" }],
        settings: settings(),
      }),
    /Bad input/,
  );
  assert.equal(openrouterCalls, 0);
});

test("the daily guard skips a provider that reached its limit", async () => {
  const { manager } = buildManager(
    {
      gemini: fakeProvider("gemini", async () => ({ text: "gemini", model: "g" })),
      openrouter: fakeProvider("openrouter", async () => ({ text: "openrouter", model: "o" })),
      ollama: fakeProvider("ollama", async () => ({ text: "ollama", model: "l" })),
    },
    { keys: { gemini: "gemini-key", openrouter: "openrouter-key" }, counts: { gemini: 1 } },
  );

  const result = await manager.chat({
    accountKey: "account",
    messages: [{ role: "user", content: "hello" }],
    settings: settings({ dailyRequestLimit: 1 }),
  });

  assert.equal(result.provider, "openrouter");
  assert.equal(result.attempts[0].outcome, "daily_limit");
});

test("Gemini uses the Interactions endpoint and extracts model output", async () => {
  const fetchStub = stubFetch(() =>
    jsonResponse({
      steps: [
        { type: "model_output", content: [{ type: "text", text: "Hola desde Gemini." }] },
      ],
    }),
  );
  try {
    const result = await gemini.chat({
      key: "gemini-key",
      messages: [
        { role: "system", content: "Cite sources." },
        { role: "user", content: "What is local-first?" },
      ],
      settings: settings(),
    });

    assert.equal(result.text, "Hola desde Gemini.");
    assert.equal(fetchStub.calls.length, 1);
    const call = fetchStub.calls[0];
    assert.match(call.url, /\/v1beta\/interactions$/);
    assert.equal(call.init.headers["x-goog-api-key"], "gemini-key");
    const body = JSON.parse(call.init.body);
    assert.equal(body.model, "gemini-3.8-flash");
    assert.equal(body.store, false);
    assert.equal(body.system_instruction, "Cite sources.");
    assert.match(body.input, /USER: What is local-first\?/);
  } finally {
    fetchStub.restore();
  }
});

test("OpenRouter only sends models ending in :free", async () => {
  const fetchStub = stubFetch(() =>
    jsonResponse({
      model: "free/model:free",
      choices: [{ message: { content: "Respuesta gratuita." } }],
      usage: { prompt_tokens: 10, completion_tokens: 4 },
    }),
  );
  try {
    const result = await openrouter.chat({
      key: "openrouter-key",
      messages: [{ role: "user", content: "hello" }],
      settings: {
        openrouter: {
          enabled: true,
          models: ["paid/model", "free/model:free"],
        },
      },
    });

    assert.equal(result.text, "Respuesta gratuita.");
    assert.equal(result.usage.inputTokens, 10);
    assert.equal(fetchStub.calls.length, 1);
    const body = JSON.parse(fetchStub.calls[0].init.body);
    assert.equal(body.model, "free/model:free");
  } finally {
    fetchStub.restore();
  }
});

test("OpenRouter listModels drops paid and non-free models", async () => {
  const fetchStub = stubFetch(() =>
    jsonResponse({
      data: [
        { id: "free/model:free", pricing: { prompt: "0", completion: "0" } },
        { id: "paid/model", pricing: { prompt: "0.1", completion: "0.2" } },
        { id: "paid/zero", pricing: { prompt: "0", completion: "0" } },
        { id: "openrouter/free", pricing: { prompt: "0", completion: "0" } },
      ],
    }),
  );
  try {
    const models = await openrouter.listModels({ key: "openrouter-key" });
    assert.deepEqual(models, ["free/model:free", "openrouter/free"]);
  } finally {
    fetchStub.restore();
  }
});

test("Ollama rejects non-loopback URLs before calling fetch", async () => {
  const fetchStub = stubFetch(() => jsonResponse({}));
  try {
    await assert.rejects(
      () =>
        ollama.chat({
          messages: [{ role: "user", content: "hello" }],
          settings: { ollama: { url: "https://example.com:11434", model: "llama3.2" } },
        }),
      /loopback/i,
    );
    await assert.rejects(
      () => ollama.listModels({ settings: { ollama: { url: "http://192.168.1.10:11434" } } }),
      /loopback/i,
    );
    assert.equal(fetchStub.calls.length, 0);
  } finally {
    fetchStub.restore();
  }
});

test("Ollama uses loopback /api/chat and extracts message.content", async () => {
  const fetchStub = stubFetch(() =>
    jsonResponse({
      message: { content: "Respuesta local." },
      prompt_eval_count: 12,
      eval_count: 5,
    }),
  );
  try {
    const result = await ollama.chat({
      messages: [{ role: "user", content: "hello" }],
      settings: { ollama: { url: "http://127.0.0.1:11434", model: "llama3.2" } },
    });

    assert.equal(result.text, "Respuesta local.");
    assert.equal(result.model, "llama3.2");
    assert.equal(result.usage.inputTokens, 12);
    assert.equal(fetchStub.calls[0].url, "http://127.0.0.1:11434/api/chat");
    const body = JSON.parse(fetchStub.calls[0].init.body);
    assert.equal(body.stream, false);
    assert.equal(body.model, "llama3.2");
  } finally {
    fetchStub.restore();
  }
});

test("Ollama pulls a model from loopback /api/pull and streams progress", async () => {
  const fetchStub = stubFetch(() =>
    streamResponse([
      '{"status":"pulling manifest"}\n',
      '{"status":"writing manifest","completed":5,"total":5}\n',
    ]),
  );
  try {
    const progress = [];
    const result = await ollama.pullModel({
      settings: { ollama: { url: "http://127.0.0.1:11434" } },
      model: "llama3.2:1b",
      onProgress: (item) => progress.push(item),
    });

    assert.equal(result.model, "llama3.2:1b");
    assert.equal(fetchStub.calls[0].url, "http://127.0.0.1:11434/api/pull");
    const body = JSON.parse(fetchStub.calls[0].init.body);
    assert.equal(body.model, "llama3.2:1b");
    assert.equal(body.stream, true);
    assert.deepEqual(
      progress.map((item) => item.status),
      ["pulling manifest", "writing manifest"],
    );
    assert.equal(progress[1].completed, 5);
  } finally {
    fetchStub.restore();
  }
});

test("Ollama rejects invalid names and non-loopback pull URLs", async () => {
  const fetchStub = stubFetch(() => jsonResponse({}));
  try {
    await assert.rejects(
      () =>
        ollama.pullModel({
          settings: { ollama: { url: "https://example.com:11434" } },
          model: "llama3.2",
        }),
      /loopback/i,
    );
    await assert.rejects(
      () =>
        ollama.pullModel({
          settings: { ollama: { url: "http://127.0.0.1:11434" } },
          model: "../bad",
        }),
      /valid Ollama model/i,
    );
    assert.equal(fetchStub.calls.length, 0);
  } finally {
    fetchStub.restore();
  }
});

test("manual model settings keep only valid free/ordered entries and fall back safely", () => {
  const normalized = normalizeAiSettings({
    manualModels: [
      { provider: "openrouter", model: "paid/model" },
      { provider: "openrouter", model: "free/model:free" },
      { provider: "gemini", model: "gemini-3.8-flash" },
      { provider: "ollama", model: "llama3.2" },
      { provider: "openrouter", model: "free/model:free" },
    ],
  });
  assert.deepEqual(normalized.manualModels, [
    { provider: "openrouter", model: "free/model:free" },
    { provider: "gemini", model: "gemini-3.8-flash" },
    { provider: "ollama", model: "llama3.2" },
  ]);

  const legacy = normalizeAiSettings({
    manualProvider: "openrouter",
    openrouter: { models: ["legacy/free:free"] },
  });
  assert.deepEqual(legacy.manualModels, [{ provider: "openrouter", model: "legacy/free:free" }]);
});

test("default free models include two different-size additions", () => {
  const normalized = normalizeAiSettings({});
  assert.ok(normalized.openrouter.models.includes("liquid/lfm-3-1.7b:free"));
  assert.ok(normalized.openrouter.models.includes("google/gemma-4-31b-it:free"));
});

test("settings normalize away paid OpenRouter models and unsafe defaults", () => {
  const normalized = normalizeAiSettings({
    allowCloud: "yes",
    dailyRequestLimit: 9999,
    openrouter: { models: ["paid/model", "free/model:free"] },
    ollama: { url: "https://example.com:11434" },
  });

  assert.equal(normalized.allowCloud, false);
  assert.equal(normalized.dailyRequestLimit, 1000);
  assert.deepEqual(normalized.openrouter.models, ["free/model:free"]);
  assert.equal(isFreeModel("free/model:free"), true);
  assert.equal(isFreeModel("paid/model"), false);
  assert.equal(normalized.ollama.enabled, false);
});
