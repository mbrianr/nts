const { test, expect, _electron } = require("@playwright/test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

function tokenFor(sub) {
  const payload = Buffer.from(
    JSON.stringify({
      sub,
      email: `${sub}@example.invalid`,
      name: "Knowledge E2E",
      exp: 4102444800,
    }),
  ).toString("base64url");
  return `header.${payload}.signature`;
}

class KnowledgeApiMock {
  constructor() {
    this.notes = new Map();
    this.folders = new Map();
    this.nextId = 1000;
  }

  async handle(route) {
    const request = route.request();
    const url = new URL(request.url());
    const pathName = url.pathname.replace(/^\/api/, "");
    const method = request.method();
    const body = request.postDataJSON() || undefined;

    if (method === "GET" && pathName === "/notes/all") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ notes: [...this.notes.values()], folders: [...this.folders.values()] }),
      });
      return;
    }

    const collection = pathName === "/notes" ? "notes" : pathName === "/folders" ? "folders" : null;
    const records = collection === "notes" ? this.notes : this.folders;
    if (method === "POST" && collection) {
      const entity = { ...(body || {}), id: this.nextId++ };
      records.set(entity.id, entity);
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(entity) });
      return;
    }

    const match = pathName.match(/^\/(notes|folders)\/(\d+)(\/content)?$/);
    if (match && method === "PUT") {
      const target = match[1] === "notes" ? this.notes : this.folders;
      const id = Number(match[2]);
      const existing = target.get(id);
      if (!existing) {
        await route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: "not found" }) });
        return;
      }
      target.set(id, { ...existing, ...(body || {}) });
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true }) });
      return;
    }

    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({}) });
  }
}

async function launchApp(profileDir, apiMock) {
  const app = await _electron.launch({
    args: [".", "--no-sandbox", `--user-data-dir=${profileDir}`],
    timeout: 30000,
  });
  const page = await app.firstWindow();
  await page.route("https://nts-api-3e8i.onrender.com/api/**", (route) => apiMock.handle(route));
  return { app, page };
}

async function ensureTestSession(page, accountId) {
  await page.evaluate((token) => window.api.setAuthToken(token), tokenFor(accountId));
  await page.reload();
  await expect(page.getByRole("link", { name: /All Notes/ })).toBeVisible();
}

async function cachedNoteContent(page, title) {
  return page.evaluate((name) => {
    const note = window.api.getCachedData().notes.find((item) => item.name === name);
    return note?.content ?? "";
  }, title);
}

async function waitForCachedContent(page, title, expected, timeout = 15000) {
  await expect
    .poll(() => cachedNoteContent(page, title), { timeout })
    .toContain(expected);
}

async function waitForCachedContentMissing(page, title, unexpected, timeout = 15000) {
  await expect
    .poll(() => cachedNoteContent(page, title), { timeout })
    .not.toContain(unexpected);
}

async function createNote(page, title, content, marker) {
  await page.locator("#addNoteBtn").click();
  await expect(page.locator("#noteTitleInput")).toBeVisible();
  await page.locator("#noteTitleInput").fill(title);
  const editor = page.locator('.cm-content[contenteditable="true"]').first();
  await editor.click();
  await page.keyboard.type(content);
  await waitForCachedContent(page, title, marker);
}

async function goToBrain(page) {
  await page.getByRole("link", { name: /Brain Graph IA/ }).click();
  await expect(page.getByRole("heading", { name: "Brain Graph IA" })).toBeVisible();
  const nav = page.getByRole("navigation", { name: "Brain Graph IA sections" });
  await expect(nav).toBeVisible();
  await expect
    .poll(() => page.locator(".sb-header-meta").textContent(), { timeout: 15000 })
    .toMatch(/\d+ docs ·/);
  return nav;
}

test("import, draft, link, restore and research diff stay reviewable", async () => {
  test.setTimeout(120000);
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "nts-brain-acceptance-"));
  const apiMock = new KnowledgeApiMock();
  const pageErrors = [];
  let app;
  try {
    ({ app } = await launchApp(profileDir, apiMock));
    const page = await app.firstWindow();
    page.on("pageerror", (error) => pageErrors.push(error.message));
    const workers = [];
    const workerObjects = [];
    page.on("worker", (worker) => {
      workers.push(worker.url());
      workerObjects.push(worker);
    });
    await ensureTestSession(page, "brain-acceptance-user");

    const noteA = [
      "Local-first storage keeps encrypted snapshots on this device.",
      "The offline sync queue replays note changes after the API returns.",
      "Research proposals need a diff, approval and a snapshot before writing.",
    ].join(" ");
    const noteB = [
      "Research proposals need a diff and approval before writing.",
      "The review queue keeps suggestions visible while a snapshot saves the previous body.",
      "An offline sync queue write is applied only after review.",
    ].join(" ");
    await createNote(page, "Local-first architecture", noteA, "Research proposals need a diff");
    await createNote(page, "Knowledge review", noteB, "snapshot saves the previous body");

    const nav = await goToBrain(page);
    await expect
      .poll(() => workers.some((url) => url.includes("knowledge-worker.js")), { timeout: 15000 })
      .toBeTruthy();
    const knowledgeWorkers = workerObjects.filter((worker) => worker.url().includes("knowledge-worker.js"));
    expect(knowledgeWorkers).toHaveLength(1);
    const knowledgeWorker = knowledgeWorkers[0];
    await expect
      .poll(() => knowledgeWorker.evaluate(() => globalThis.__ntsKnowledgeBuild?.reused ?? -1), {
        timeout: 15000,
      })
      .toBe(0);
    await nav.getByRole("button", { name: /Sources/ }).click();
    await page.getByRole("button", { name: "Paste conversation" }).click();

    const sourceBody = [
      "# Architecture decisions",
      "",
      "Local-first storage keeps encrypted snapshots on this device.",
      "The offline sync queue replays note changes after the API returns.",
      "Research proposals need a diff, approval and a snapshot before writing.",
      "",
      "We decided to keep the knowledge store local-first and encrypted.",
      "The offline sync queue should replay note changes after the API returns.",
      "Open question: should embeddings be enabled before measuring lexical recall?",
      "The next step is to add snapshot tests and a reversible research diff.",
      "A review queue keeps every proposal visible until a human approves it.",
    ].join("\n");

    await page.getByPlaceholder("e.g. Architecture decisions — October").fill("Architecture decisions");
    await page.getByPlaceholder("Paste the thread, including decisions and open questions…").fill(sourceBody);
    await page.getByRole("button", { name: "Import conversation" }).click();
    await expect(page.getByText("Architecture decisions", { exact: true })).toBeVisible();
    await expect
      .poll(() => page.locator(".sb-header-meta").textContent(), { timeout: 15000 })
      .toMatch(/3 docs ·/);

    // A misspelled term has no exact BM25 match; the local vector score must
    // still retrieve the sources and the answer must cite them.
    await nav.getByRole("button", { name: /Assistant/ }).click();
    await page.getByPlaceholder("Ask about a decision, a concept, a project…").fill("encryptd snapshots");
    await page.getByRole("button", { name: "Ask", exact: true }).click();
    const answer = page.locator(".sb-msg-assistant").last();
    await expect(answer).toBeVisible();
    await expect(answer).toContainText("Architecture decisions");
    await expect(answer.locator(".sb-citations .sb-cite-title").first()).toBeVisible();
    await nav.getByRole("button", { name: /Sources/ }).click();

    await page.getByRole("button", { name: /Analyze 1 new/ }).click();
    await nav.getByRole("button", { name: /Review/ }).click();
    const draftCard = page
      .locator(".sb-review-card")
      .filter({ hasText: "Draft a knowledge note from “Architecture decisions”" })
      .first();
    await expect(draftCard).toBeVisible();
    await draftCard.getByRole("button", { name: "Edit draft" }).click();
    const draftDialog = page.getByRole("dialog", { name: "Create a draft note" });
    await expect(draftDialog).toBeVisible();
    await page.getByRole("button", { name: "Create note", exact: true }).click();
    await waitForCachedContent(page, "Architecture decisions", "Distilled from conversation");

    const linkCard = page
      .locator(".sb-review-card")
      .filter({ hasText: "Local-first architecture" })
      .filter({ has: page.locator(".sb-kind-link") })
      .first();
    await expect(linkCard).toBeVisible();
    await linkCard.getByRole("button", { name: "Review change" }).click();
    const linkDialog = page.getByRole("dialog", { name: "Apply this change" });
    await expect(linkDialog).toBeVisible();
    await page.getByRole("button", { name: "Apply to note", exact: true }).click();
    await waitForCachedContent(page, "Local-first architecture", "Source: Architecture decisions");

    await nav.getByRole("button", { name: /Activity/ }).click();
    const linkSnapshot = page
      .locator(".sb-version-list li")
      .filter({ hasText: "Local-first architecture" })
      .first();
    await expect(linkSnapshot).toBeVisible();
    await linkSnapshot.getByRole("button", { name: "Restore" }).click();
    await expect(page.getByRole("dialog", { name: "Restore this snapshot?" })).toBeVisible();
    await page.getByRole("button", { name: "Restore note" }).click();
    await waitForCachedContentMissing(page, "Local-first architecture", "Source: Architecture decisions");

    await nav.getByRole("button", { name: /Research/ }).click();
    await page.getByRole("button", { name: "New brief" }).first().click();
    await page.getByPlaceholder("What should be researched, and why?").fill("Update the local-first architecture brief");
    await page.getByPlaceholder("Start typing a note title").fill("Local-first architecture");
    await page.getByRole("button", { name: "Create brief" }).click();

    await page.locator(".sb-result").fill(
      [
        "Local-first storage remains appropriate, with encrypted snapshots and an explicit conflict check.",
        "",
        "Sources:",
        "- Local architecture notes, reviewed 2026.",
        "- Offline sync notes, reviewed 2026.",
      ].join("\n"),
    );
    await page.getByRole("button", { name: "Save result" }).click();
    await page.getByRole("button", { name: "Prepare diff" }).click();
    await expect(page.locator(".sb-notice")).toContainText("Diff prepared");

    await nav.getByRole("button", { name: /Review/ }).click();
    const researchUpdate = page
      .locator(".sb-review-card")
      .filter({ hasText: "Update the local-first architecture brief" })
      .first();
    await expect(researchUpdate).toBeVisible();
    await researchUpdate.getByRole("button", { name: "Review diff" }).click();
    const researchDialog = page.getByRole("dialog", { name: "Review research update" });
    await expect(researchDialog).toBeVisible();
    await expect(researchDialog.locator(".sb-diff-line.is-add").first()).toBeVisible();
    await page.getByRole("button", { name: "Apply update" }).click();
    await waitForCachedContent(page, "Local-first architecture", "## Research update");

    await nav.getByRole("button", { name: /Activity/ }).click();
    const researchSnapshot = page
      .locator(".sb-version-list li")
      .filter({ hasText: "Applied research update" })
      .first();
    await expect(researchSnapshot).toBeVisible();
    await researchSnapshot.getByRole("button", { name: "Restore" }).click();
    await expect(page.getByRole("dialog", { name: "Restore this snapshot?" })).toBeVisible();
    await page.getByRole("button", { name: "Restore note" }).click();
    await waitForCachedContentMissing(page, "Local-first architecture", "## Research update");

    expect(workerObjects.filter((worker) => worker.url().includes("knowledge-worker.js"))).toHaveLength(1);
    await expect
      .poll(() => knowledgeWorker.evaluate(() => globalThis.__ntsKnowledgeBuild?.reused ?? 0), {
        timeout: 15000,
      })
      .toBeGreaterThan(0);

    expect(pageErrors).toEqual([]);
  } finally {
    if (app) await app.close();
    fs.rmSync(profileDir, { recursive: true, force: true });
  }
});

test("legacy knowledge data migrates into encrypted account storage", async () => {
  test.setTimeout(90000);
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "nts-brain-migration-"));
  const apiMock = new KnowledgeApiMock();
  const pageErrors = [];
  let app;
  try {
    ({ app } = await launchApp(profileDir, apiMock));
    const page = await app.firstWindow();
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await ensureTestSession(page, "brain-migration-user");
    const accountKey = "brain-migration-user@example.invalid";
    const legacyKey = `nts_brain_ia_v1:${accountKey}`;

    await page.evaluate(
      ({ key, storage }) => localStorage.setItem(key, storage),
      {
        key: legacyKey,
        storage: JSON.stringify({
          version: 1,
          sources: [
            {
              id: "legacy-source",
              kind: "conversation",
              title: "Legacy imported source",
              origin: "legacy",
              provider: "Manual",
              content: "Legacy conversation content that should migrate into encrypted storage.",
              capturedAt: 1,
              hash: "legacy-hash",
              redactions: 0,
            },
          ],
          suggestions: [],
          versions: [],
          research: [],
          runs: [],
          activity: [],
          chat: [],
          automations: [],
          reviewed: {},
          settings: {
            excludeNoteIds: [],
            redactSecrets: true,
            ollama: { enabled: false, url: "http://127.0.0.1:11434", model: "llama3.2" },
          },
        }),
      },
    );
    await page.reload();
    await expect(page.getByRole("link", { name: /All Notes/ })).toBeVisible();

    const nav = await goToBrain(page);
    await nav.getByRole("button", { name: /Sources/ }).click();
    await expect(page.getByText("Legacy imported source", { exact: true })).toBeVisible();

    await expect
      .poll(
        () =>
          page.evaluate(async (key) => {
            const result = await window.api.loadKnowledgeStore(key);
            return result?.ok && result?.found ? result.data || "" : "";
          }, accountKey),
        { timeout: 15000 },
      )
      .toContain("Legacy imported source");

    await expect
      .poll(() => page.evaluate((key) => localStorage.getItem(key), legacyKey), { timeout: 15000 })
      .toBeNull();

    expect(pageErrors).toEqual([]);
  } finally {
    if (app) await app.close();
    fs.rmSync(profileDir, { recursive: true, force: true });
  }
});
