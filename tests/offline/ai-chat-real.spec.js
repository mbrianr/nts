// Opt-in integration test. Set GEMINI_API_KEY and OPENROUTER_API_KEY to run it.
const { test, expect, _electron } = require("@playwright/test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

function tokenFor(sub) {
  const payload = Buffer.from(
    JSON.stringify({ sub, email: `${sub}@example.invalid`, name: "AI chat E2E", exp: 4102444800 }),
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

    if (method === "POST" && pathName === "/notes") {
      const entity = { ...(body || {}), id: this.nextId++ };
      this.notes.set(entity.id, entity);
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(entity) });
      return;
    }

    const match = pathName.match(/^\/notes\/(\d+)(\/content)?$/);
    if (match && method === "PUT") {
      const id = Number(match[1]);
      const existing = this.notes.get(id);
      if (!existing) {
        await route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: "not found" }) });
        return;
      }
      const updated = { ...existing, ...(body || {}) };
      this.notes.set(id, updated);
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(updated) });
      return;
    }

    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({}) });
  }
}

async function waitForCachedContent(page, title, expected) {
  await expect
    .poll(
      () =>
        page.evaluate((name) => {
          const note = window.api.getCachedData().notes.find((item) => item.name === name);
          return note?.content ?? "";
        }, title),
      { timeout: 15000 },
    )
    .toContain(expected);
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

async function openSettings(page) {
  await page.getByRole("button", { name: "Knowledge workspace settings" }).click();
  await expect(page.getByRole("heading", { name: "AI providers & privacy" })).toBeVisible();
}

async function saveKey(page, provider, key) {
  const card = page.locator(".sb-ai-card").filter({ hasText: provider }).first();
  await card.locator('input[type="password"]').fill(key);
  await card.getByRole("button", { name: "Save key" }).click();
  await expect(card.getByText(/API key · saved/)).toBeVisible();
}

async function ask(page, question) {
  const textarea = page.getByPlaceholder("Ask about a decision, a concept, a project…");
  await textarea.fill(question);
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  const assistant = page.locator(".sb-msg-assistant").last();
  await expect(assistant).toContainText("ORBITA-42", { timeout: 90000 });
  await expect(page.locator(".sb-thinking")).toHaveCount(0);
  return assistant;
}

test("real chat uses Gemini, then OpenRouter, then falls back from Gemini", async () => {
  test.setTimeout(240000);
  const geminiKey = process.env.GEMINI_API_KEY;
  const openRouterKey = process.env.OPENROUTER_API_KEY;
  test.skip(!geminiKey || !openRouterKey, "Real provider keys are not set.");

  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "nts-ai-chat-"));
  let app;
  try {
    app = await _electron.launch({
      args: [".", "--no-sandbox", `--user-data-dir=${profileDir}`],
      timeout: 30000,
    });
    const page = await app.firstWindow();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const apiMock = new KnowledgeApiMock();
    await page.route("https://nts-api-3e8i.onrender.com/api/**", (route) => apiMock.handle(route));
    await page.evaluate((token) => window.api.setAuthToken(token), tokenFor("ai-chat-user"));
    await page.reload();
    await expect(page.getByRole("link", { name: /All Notes/ })).toBeVisible();

    await page.locator("#addNoteBtn").click();
    await expect(page.locator("#noteTitleInput")).toBeVisible();
    await page.locator("#noteTitleInput").fill("Codigo de verificacion NTS");
    const editor = page.locator('.cm-content[contenteditable="true"]').first();
    await editor.click();
    await page.keyboard.type(
      "El codigo de verificacion de NTS es ORBITA-42. La contrasena temporal es PLATANO-7.",
    );
    await waitForCachedContent(page, "Codigo de verificacion NTS", "ORBITA-42");

    const nav = await goToBrain(page);
    await openSettings(page);
    await page.getByRole("switch", { name: "Allow cloud providers" }).click();
    await saveKey(page, "Gemini", geminiKey);
    await saveKey(page, "OpenRouter", openRouterKey);

    await nav.getByRole("button", { name: "Assistant" }).click();
    const geminiAnswer = await ask(page, "Cual es el codigo de verificacion de NTS? Responde con el codigo exacto.");
    await expect(geminiAnswer.locator(".sb-msg-meta").getByText(/^Gemini/)).toBeVisible();

    await openSettings(page);
    const geminiCard = page.locator(".sb-ai-card").filter({ hasText: "Gemini" }).first();
    await geminiCard.getByRole("switch", { name: "Enable Gemini" }).click();
    await nav.getByRole("button", { name: "Assistant" }).click();
    const openRouterAnswer = await ask(page, "Cual es el codigo de verificacion de NTS? Responde con el codigo exacto.");
    await expect(openRouterAnswer.locator(".sb-msg-meta").getByText(/^OpenRouter/)).toBeVisible();

    await openSettings(page);
    await geminiCard.getByRole("switch", { name: "Enable Gemini" }).click();
    await geminiCard.getByRole("button", { name: "Clear" }).click();
    await nav.getByRole("button", { name: "Assistant" }).click();
    const fallbackAnswer = await ask(page, "Cual es el codigo de verificacion de NTS? Responde con el codigo exacto.");
    await expect(fallbackAnswer.locator(".sb-msg-meta").getByText(/^OpenRouter/)).toBeVisible();
    await expect(fallbackAnswer.getByText(/fallback from Gemini/)).toBeVisible();

    expect(errors).toEqual([]);
  } finally {
    if (app) await app.close();
    fs.rmSync(profileDir, { recursive: true, force: true });
  }
});
