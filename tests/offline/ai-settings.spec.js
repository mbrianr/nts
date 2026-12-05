const { test, expect, _electron } = require("@playwright/test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

function tokenFor(sub) {
  const payload = Buffer.from(
    JSON.stringify({ sub, email: `${sub}@example.invalid`, name: "AI E2E", exp: 4102444800 }),
  ).toString("base64url");
  return `header.${payload}.signature`;
}

test("settings saves keys in the main process and tests both cloud providers", async () => {
  test.setTimeout(120000);
  const geminiKey = process.env.GEMINI_API_KEY;
  const openRouterKey = process.env.OPENROUTER_API_KEY;
  test.skip(!geminiKey || !openRouterKey, "Real provider keys are not set.");

  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "nts-ai-settings-"));
  let app;
  try {
    app = await _electron.launch({
      args: [".", "--no-sandbox", `--user-data-dir=${profileDir}`],
      timeout: 30000,
    });
    const page = await app.firstWindow();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("https://nts-api-3e8i.onrender.com/api/**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ notes: [], folders: [] }),
      }),
    );
    await page.evaluate((token) => window.api.setAuthToken(token), tokenFor("ai-settings-user"));
    await page.reload();
    await expect(page.getByRole("link", { name: /All Notes/ })).toBeVisible();
    await page.getByRole("link", { name: /Brain Graph IA/ }).click();
    await expect(page.getByRole("heading", { name: "Brain Graph IA" })).toBeVisible();
    await page.getByRole("button", { name: "Knowledge workspace settings" }).click();
    await expect(page.getByRole("heading", { name: "AI providers & privacy" })).toBeVisible();

    await page.getByRole("switch", { name: "Allow cloud providers" }).click();

    const geminiCard = page.locator(".sb-ai-card").filter({ hasText: "Gemini" }).first();
    await geminiCard.locator('input[type="password"]').fill(geminiKey);
    await geminiCard.getByRole("button", { name: "Save key" }).click();
    await expect(geminiCard.getByText(/API key · saved/)).toBeVisible();
    await geminiCard.getByRole("button", { name: "Test connection" }).click();
    await expect(geminiCard.getByText(/Reachable in/)).toBeVisible({ timeout: 45000 });

    const openRouterCard = page.locator(".sb-ai-card").filter({ hasText: "OpenRouter" }).first();
    await openRouterCard.locator('input[type="password"]').fill(openRouterKey);
    await openRouterCard.getByRole("button", { name: "Save key" }).click();
    await expect(openRouterCard.getByText(/API key · saved/)).toBeVisible();
    await openRouterCard.getByRole("button", { name: "Test connection" }).click();
    await expect(openRouterCard.getByText(/Reachable in/)).toBeVisible({ timeout: 45000 });

    expect(errors).toEqual([]);
  } finally {
    if (app) await app.close();
    fs.rmSync(profileDir, { recursive: true, force: true });
  }
});
