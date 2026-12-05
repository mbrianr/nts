const { test, expect, _electron } = require("@playwright/test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

function tokenFor(sub) {
  const payload = Buffer.from(
    JSON.stringify({
      sub,
      email: `${sub}@example.invalid`,
      name: "Import E2E",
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

const CHATGPT_EXPORT = JSON.stringify([
  {
    title: "NTS architecture",
    create_time: 1_700_000_000,
    mapping: {
      system: {
        message: {
          author: { role: "system" },
          content: { parts: ["You are a helpful assistant."] },
          create_time: 1_700_000_000,
        },
      },
      first: {
        message: {
          author: { role: "user" },
          content: { parts: ["Should notes live in SQLite?"] },
          create_time: 1_700_000_002,
        },
      },
      second: {
        message: {
          author: { role: "assistant" },
          content: { parts: ["Yes, with a local index and a hash column."] },
          create_time: 1_700_000_004,
        },
      },
      third: {
        message: {
          author: { role: "user" },
          content: { parts: ["And migrations?"] },
          create_time: 1_700_000_003,
        },
      },
    },
  },
]);

const CLAUDE_EXPORT = JSON.stringify([
  {
    name: "Claude chat",
    created_at: "2024-03-04T10:00:00.000Z",
    chat_messages: [
      { sender: "human", text: "Draft an outline." },
      { sender: "assistant", text: "Here is a possible outline." },
    ],
  },
]);

const MESSAGE_LIST = JSON.stringify({
  title: "Team thread",
  messages: [
    { role: "user", content: "Ship it?" },
    { role: "assistant", content: "After the tests pass." },
  ],
});

const NTS_NOTE = JSON.stringify({ note: { title: "Offline sync", content: "Queue first, retry later." } });

const MARKDOWN = "# Release\n\nLocal first.\n";
const CSV = "title,body\none,two\n";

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

async function addSeedNote(page) {
  await page.locator("#addNoteBtn").click();
  await expect(page.locator("#noteTitleInput")).toBeVisible();
  await page.locator("#noteTitleInput").fill("Seed note");
  const editor = page.locator('.cm-content[contenteditable="true"]').first();
  await editor.click();
  await page.keyboard.type("Seed content for the knowledge index.");
  await expect
    .poll(() => page.evaluate(() => window.api.getCachedData().notes.some((n) => n.name === "Seed note")), {
      timeout: 15000,
    })
    .toBe(true);
}

async function openSources(page) {
  await page.getByRole("link", { name: /Brain Graph IA/ }).click();
  await expect(page.getByRole("heading", { name: "Brain Graph IA" })).toBeVisible();
  await expect
    .poll(() => page.locator(".sb-header-meta").textContent(), { timeout: 15000 })
    .toMatch(/\d+ docs ·/);
  const nav = page.getByRole("navigation", { name: "Brain Graph IA sections" });
  await nav.getByRole("button", { name: /Sources/ }).click();
  await expect(page.getByRole("heading", { name: "Sources", exact: true })).toBeVisible();
  return nav;
}

async function storedSources(page, accountKey) {
  return page.evaluate(async (key) => {
    const result = await window.api.loadKnowledgeStore(key);
    if (!result?.ok || !result.found || !result.data) return [];
    return JSON.parse(result.data).sources ?? [];
  }, accountKey);
}

async function importFiles(page, files) {
  await page.locator('input[type="file"]').setInputFiles(files);
}

test("every import format goes through the review dialog and the range is honored", async () => {
  test.setTimeout(180000);
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "nts-import-e2e-"));
  const fixtures = fs.mkdtempSync(path.join(os.tmpdir(), "nts-import-fixtures-"));
  const apiMock = new KnowledgeApiMock();
  const pageErrors = [];
  let app;
  try {
    const chatGpt = path.join(fixtures, "conversations.json");
    fs.writeFileSync(chatGpt, CHATGPT_EXPORT);
    const claude = path.join(fixtures, "claude-conversations.json");
    fs.writeFileSync(claude, CLAUDE_EXPORT);
    const messages = path.join(fixtures, "thread.json");
    fs.writeFileSync(messages, MESSAGE_LIST);
    const note = path.join(fixtures, "note.json");
    fs.writeFileSync(note, NTS_NOTE);
    const markdown = path.join(fixtures, "release-notes.md");
    fs.writeFileSync(markdown, MARKDOWN);
    const csv = path.join(fixtures, "table.csv");
    fs.writeFileSync(csv, CSV);
    const pdf = path.join(fixtures, "paper.pdf");
    fs.writeFileSync(pdf, "%PDF-1.7 ...");
    const broken = path.join(fixtures, "broken.json");
    fs.writeFileSync(broken, "{not json");

    ({ app } = await launchApp(profileDir, apiMock));
    const page = await app.firstWindow();
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await ensureTestSession(page, "brain-import-user");
    await addSeedNote(page);
    await openSources(page);

    const accountKey = "brain-import-user@example.invalid";
    const review = page.getByRole("dialog", { name: "Review import" });

    // 1) ChatGPT export: review opens, shows the conversation and its range.
    await importFiles(page, chatGpt);
    await expect(review).toBeVisible();
    await expect(review).toContainText("ChatGPT export · conversations.json");
    await expect(review).toContainText("· 4 messages");
    const from = review.getByLabel("First message of NTS architecture");
    const to = review.getByLabel("Last message of NTS architecture");
    await expect(from).toHaveValue("1");
    await expect(to).toHaveValue("4");
    await from.fill("2");
    await to.fill("3");
    await review.getByRole("button", { name: "Import 1", exact: true }).click();
    await expect(review).toBeHidden();

    await expect
      .poll(async () => (await storedSources(page, accountKey)).length, { timeout: 15000 })
      .toBe(1);
    let sources = await storedSources(page, accountKey);
    expect(sources[0].title).toBe("NTS architecture");
    expect(sources[0].origin).toContain("messages 2–3 of 4");
    expect(sources[0].content).toContain("Should notes live in SQLite?");
    expect(sources[0].content).toContain("And migrations?");
    expect(sources[0].content).not.toContain("helpful assistant");
    expect(sources[0].content).not.toContain("hash column");
    await expect(page.locator(".sb-table-row").filter({ hasText: "NTS architecture" }).first()).toBeVisible();

    // 2) Claude export and a plain message list both open the review dialog.
    await importFiles(page, [claude, messages]);
    await expect(review).toBeVisible();
    await expect(review).toContainText("Claude export · claude-conversations.json");
    await expect(review).toContainText("Message list · thread.json");
    await expect(review).toContainText("Team thread");
    await review.getByRole("button", { name: "Import 2", exact: true }).click();
    await expect(review).toBeHidden();
    await expect.poll(async () => (await storedSources(page, accountKey)).length, { timeout: 15000 }).toBe(3);

    // 3) NTS note, Markdown and CSV import directly with no review dialog.
    await importFiles(page, [note, markdown, csv]);
    await expect(review).toBeHidden();
    await expect.poll(async () => (await storedSources(page, accountKey)).length, { timeout: 15000 }).toBe(6);
    sources = await storedSources(page, accountKey);
    expect(sources.map((source) => source.title)).toEqual(
      expect.arrayContaining(["Offline sync", "release-notes", "table"]),
    );

    // 4) PDF and invalid JSON are refused inside the review dialog.
    await importFiles(page, [pdf, broken]);
    await expect(review).toBeVisible();
    await expect(review).toContainText("PDF decoding is not implemented yet");
    await expect(review).toContainText("This file is not valid JSON");
    await expect(review).toContainText("Nothing to import.");
    await expect(review.getByRole("button", { name: "Import 0", exact: true })).toBeDisabled();
    await review.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(review).toBeHidden();
    expect(await storedSources(page, accountKey)).toHaveLength(6);

    expect(pageErrors).toEqual([]);
  } finally {
    if (app) await app.close();
    fs.rmSync(profileDir, { recursive: true, force: true });
    fs.rmSync(fixtures, { recursive: true, force: true });
  }
});
