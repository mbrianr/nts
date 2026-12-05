const { test, expect, _electron } = require("@playwright/test");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

function tokenFor(sub) {
  const payload = Buffer.from(
    JSON.stringify({
      sub,
      email: `${sub}@example.invalid`,
      name: "Ollama download E2E",
      exp: 4102444800,
    }),
  ).toString("base64url");
  return `header.${payload}.signature`;
}

async function launchFakeOllama() {
  const pulled = [];
  const server = http.createServer((request, response) => {
    if (request.method === "GET" && request.url === "/api/tags") {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ models: pulled.map((name) => ({ name })) }));
      return;
    }

    if (request.method === "POST" && request.url === "/api/pull") {
      let raw = "";
      request.on("data", (chunk) => {
        raw += chunk;
      });
      request.on("end", () => {
        let model = "";
        try {
          model = JSON.parse(raw).model || "";
        } catch {
          /* The app should send valid JSON; the assertion below reports it. */
        }
        if (model) pulled.push(model);
        response.writeHead(200, { "Content-Type": "application/x-ndjson" });
        response.write('{"status":"pulling manifest"}\n');
        setTimeout(() => response.write('{"status":"pulling layers","completed":50,"total":100}\n'), 100);
        setTimeout(() => {
          response.write('{"status":"writing manifest","completed":100,"total":100}\n');
          response.end();
        }, 250);
      });
      return;
    }

    if (request.method === "POST" && request.url === "/api/chat") {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ message: { content: "OK" } }));
      return;
    }

    response.writeHead(404, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ error: "not found" }));
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Fake Ollama did not bind.");
  return {
    pulled,
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function openSettings(page) {
  await page.getByRole("button", { name: "Knowledge workspace settings" }).click();
  await expect(page.getByRole("heading", { name: "AI providers & privacy" })).toBeVisible();
}

test("manual model picker downloads a local Ollama model", async () => {
  test.setTimeout(120000);
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "nts-ollama-download-"));
  const ollama = await launchFakeOllama();
  const pageErrors = [];
  let app;
  try {
    app = await _electron.launch({
      args: [".", "--no-sandbox", `--user-data-dir=${profileDir}`],
      timeout: 30000,
    });
    const page = await app.firstWindow();
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.route("https://nts-api-3e8i.onrender.com/api/**", (route) => {
      const url = new URL(route.request().url());
      const payload = url.pathname.endsWith("/notes/all")
        ? { notes: [], folders: [] }
        : {};
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(payload),
      });
    });

    await page.evaluate((token) => window.api.setAuthToken(token), tokenFor("ollama-download-user"));
    await page.reload();
    await expect(page.getByRole("link", { name: /All Notes/ })).toBeVisible();

    await page.getByRole("link", { name: /Brain Graph IA/ }).click();
    await expect(page.getByRole("heading", { name: "Brain Graph IA" })).toBeVisible();
    await openSettings(page);

    const ollamaCard = page.locator(".sb-ai-card").filter({ hasText: "Ollama" }).first();
    await ollamaCard.getByLabel("Endpoint").fill(ollama.url);

    await page.locator(".sb-form.sb-form-grid").first().locator("select").first().selectOption("manual");
    const manualModel = page.locator(".sb-manual-model select");
    await expect(manualModel).toBeVisible();
    await manualModel.selectOption("ollama::llama3.2:1b");

    const manualPanel = page.locator(".sb-manual-model");
    await expect(manualPanel.getByText("llama3.2:1b", { exact: true })).toBeVisible();
    await manualPanel.getByRole("button", { name: "Download model" }).click();
    await expect
      .poll(() => ollama.pulled, { timeout: 30000 })
      .toContain("llama3.2:1b");
    await expect(manualPanel.getByRole("button", { name: "Re-download model" })).toBeVisible({
      timeout: 30000,
    });
    await expect(manualPanel.getByText("Installed", { exact: true })).toBeVisible();

    expect(pageErrors).toEqual([]);
  } finally {
    if (app) await app.close();
    await ollama.close();
    fs.rmSync(profileDir, { recursive: true, force: true });
  }
});
