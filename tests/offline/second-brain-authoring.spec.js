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
      name: "Authoring E2E",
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

async function createNote(page, title, content, marker) {
  await page.locator("#addNoteBtn").click();
  await expect(page.locator("#noteTitleInput")).toBeVisible();
  await page.locator("#noteTitleInput").fill(title);
  const editor = page.locator('.cm-content[contenteditable="true"]').first();
  await editor.click();
  // insertText is atomic: typing char by char can drop letters while the editor re-renders.
  await page.keyboard.insertText(content);
  await expect
    .poll(
      () =>
        page.evaluate((name) => {
          const note = window.api.getCachedData().notes.find((item) => item.name === name);
          return note?.content ?? "";
        }, title),
      { timeout: 15000 },
    )
    .toContain(marker);
}

const PLAN = {
  title: "Storage review cadence",
  folder: "AI Brain/Operations",
  tags: ["storage", "review"],
  body: [
    "Review the storage decision every quarter so the snapshot policy stays current.",
    "",
    "## Decision",
    "",
    "The review covers encryption, snapshot retention and the offline queue.",
    "",
    "## Related",
    "",
    "See [[Local-first architecture]] and [[Knowledge review]] for the original decisions.",
  ].join("\n"),
  reason: "Keeps the storage policy reviewed.",
};

const IDEA_RESULT = [
  "## Idea: Retention pruning checklist",
  "",
  "- Confirm who signs off the quarterly review.",
  "- Record the retention window for each snapshot type.",
].join("\n");

const RESEARCH_RESULT = [
  "## Findings",
  "",
  "- The retention window follows the quarterly storage review.",
  "- Snapshots older than the window are pruned only after sign-off.",
  "",
  "## Open questions",
  "",
  "- Who signs off the review?",
].join("\n");

const PLAN_RESULT = [
  "# Plan — 2026-12-06",
  "",
  "## Topics",
  "",
  "- **Retention** — the notes agree on a quarterly storage review.",
  "",
  "## Missing notes",
  "",
  "- **Retention sign-off** — nobody owns the pruning decision yet.",
  "  - Record who approves pruning.",
  "  - Record the date of the last review.",
  "",
  "## Next actions",
  "",
  "- Confirm the retention window before the next sweep.",
].join("\n");

const EXPANDED = [
  "Local-first storage keeps encrypted snapshots on this device, and the offline sync queue replays changes after the API returns.",
  "",
  "## Operations",
  "",
  "Expanded from related notes: run a quarterly storage review and record the retention window.",
  "",
  "## Open question",
  "",
  "Which snapshots can be pruned once the review is signed off?",
].join("\n");

/** Local Ollama stand-in: the app only talks to loopback, so this is a real request path. */
async function startOllamaMock() {
  const server = http.createServer((request, response) => {
    let raw = "";
    request.on("data", (chunk) => (raw += chunk));
    request.on("end", () => {
      response.setHeader("Content-Type", "application/json");
      const url = request.url || "";
      if (url.endsWith("/api/tags")) {
        response.end(JSON.stringify({ models: [{ name: "llama3.2" }] }));
        return;
      }
      if (url.endsWith("/api/chat")) {
        const isExpansion = raw.includes("CURRENT NOTE");
        const isResearch = raw.includes("research assistant inside NTS");
        const isIdeas = raw.includes("ideation assistant inside NTS");
        const isPlan = raw.includes("planning agent inside NTS");
        const content = isPlan
          ? PLAN_RESULT
          : isIdeas
            ? IDEA_RESULT
            : isResearch
              ? RESEARCH_RESULT
              : JSON.stringify(isExpansion ? { body: EXPANDED, summary: "Added the operations section." } : PLAN);
        response.end(
          JSON.stringify({
            message: { content },
            prompt_eval_count: 120,
            eval_count: 60,
          }),
        );
        return;
      }
      response.end("{}");
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}` };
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

test("the assistant writes a note into a new folder and the index picks it up", async () => {
  test.setTimeout(150000);
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "nts-brain-authoring-"));
  const apiMock = new KnowledgeApiMock();
  const pageErrors = [];
  let app;
  try {
    ({ app } = await launchApp(profileDir, apiMock));
    const page = await app.firstWindow();
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await ensureTestSession(page, "brain-authoring-user");

    await createNote(
      page,
      "Encrypted snapshots",
      "Local-first storage keeps encrypted snapshots on this device. Every accepted edit saves a snapshot first.",
      "encrypted snapshots",
    );

    const nav = await goToBrain(page);
    await nav.getByRole("button", { name: /Assistant/ }).click();

    // Without a provider, an instruction alone cannot be written; the write
    // dialog must explain that instead of failing silently. It is reachable
    // from the toolbar, so it also works when the rail is hidden.
    await page.getByRole("button", { name: "Write a note" }).click();
    const writeDialog = page.getByRole("dialog", { name: "Write a note" });
    await expect(writeDialog).toBeVisible();
    await writeDialog
      .getByPlaceholder("A decision, a topic, what the note should capture…")
      .fill("Document the storage decision");
    await writeDialog.getByRole("button", { name: "Draft note" }).click();
    await expect(page.locator(".toast-notification")).toContainText("Configure an AI provider");
    await writeDialog.getByRole("button", { name: "Cancel" }).click();
    await expect(page.locator(".toast-notification")).toBeHidden({ timeout: 10000 });

    await page.getByPlaceholder("Ask about a decision, a concept, a project…").fill("encrypted snapshots");
    await page.getByRole("button", { name: "Ask", exact: true }).click();
    const answer = page.locator(".sb-msg-assistant").last();
    await expect(answer).toBeVisible();
    await answer.getByRole("button", { name: "Save as note" }).click();

    const dialog = page.getByRole("dialog", { name: "Draft note" });
    await expect(dialog).toBeVisible();
    const titleField = dialog.locator("label").filter({ hasText: "Title" }).locator("input");
    const folderField = dialog.locator("label").filter({ hasText: "Folder" }).locator("input");
    const bodyField = dialog.locator("label").filter({ hasText: "Body" }).locator("textarea");
    await expect(titleField).not.toHaveValue("");
    await expect(bodyField).not.toHaveValue("");

    await titleField.fill("Storage snapshot");
    await folderField.fill("AI Brain/QA Folder");
    await bodyField.fill(
      [
        "QA marker: the storage decision captured from the assistant.",
        "",
        "## Decision",
        "",
        "Snapshots stay encrypted on this device and every accepted edit writes one first.",
      ].join("\n"),
    );
    await page.getByRole("button", { name: "Create note", exact: true }).click();

    await expect(page.locator(".toast-notification")).toContainText("Note created in AI Brain/QA Folder");

    const stored = await page.evaluate(() => {
      const data = window.api.getCachedData();
      const note = data.notes.find((item) => item.name === "Storage snapshot");
      const folder = data.folders.find((item) => item.name === "QA Folder");
      const root = folder ? data.folders.find((item) => item.id === folder.parentId) : null;
      return { note: note ?? null, folder: folder ?? null, root: root ?? null };
    });
    expect(stored.note).not.toBeNull();
    expect(stored.note.content).toContain("QA marker");
    expect(stored.note.folderId).toBe(stored.folder.id);
    expect(stored.root.name).toBe("AI Brain");
    // The path already started with the root: it must not nest twice.
    expect(await page.evaluate(() => window.api.getCachedData().folders.filter((item) => item.name === "AI Brain").length)).toBe(1);

    // Reindexación: the new note reaches the index and later answers.
    await expect
      .poll(() => page.locator(".sb-header-meta").textContent(), { timeout: 30000 })
      .toMatch(/2 docs ·/);
    await page.getByPlaceholder("Ask about a decision, a concept, a project…").fill("QA marker");
    await page.getByRole("button", { name: "Ask", exact: true }).click();
    await expect(page.locator(".sb-msg-assistant").last()).toContainText("Storage snapshot");
    const citations = page.locator(".sb-msg-assistant").last().locator(".sb-citations .sb-cite-title");
    await expect(citations.first()).toHaveText("Storage snapshot");

    expect(pageErrors).toEqual([]);
  } finally {
    if (app) await app.close();
    fs.rmSync(profileDir, { recursive: true, force: true });
  }
});

test("a local model writes a note and expands an existing one through the diff review", async () => {
  test.setTimeout(180000);
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "nts-brain-ai-authoring-"));
  const apiMock = new KnowledgeApiMock();
  const pageErrors = [];
  const { server, url } = await startOllamaMock();
  let app;
  try {
    ({ app } = await launchApp(profileDir, apiMock));
    const page = await app.firstWindow();
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await ensureTestSession(page, "brain-ai-authoring-user");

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

    // Wire the app to the loopback mock, exactly as a real local model.
    await page.getByRole("button", { name: "Knowledge workspace settings" }).click();
    await page.getByRole("switch", { name: "Enable Ollama" }).click();
    const endpoint = page
      .locator(".sb-ai-card")
      .filter({ hasText: "Ollama" })
      .locator("label")
      .filter({ hasText: "Endpoint" })
      .locator("input");
    await endpoint.fill(url);
    await nav.getByRole("button", { name: /Assistant/ }).click();

    await page.getByRole("button", { name: "Write a note" }).click();
    const writeDialog = page.getByRole("dialog", { name: "Write a note" });
    await writeDialog
      .getByPlaceholder("A decision, a topic, what the note should capture…")
      .fill("Document how often the storage decision is reviewed");
    await writeDialog.getByRole("button", { name: "Draft note" }).click();

    const draftDialog = page.getByRole("dialog", { name: "Draft note" });
    await expect(draftDialog).toBeVisible({ timeout: 30000 });
    const titleField = draftDialog.locator("label").filter({ hasText: "Title" }).locator("input");
    const folderField = draftDialog.locator("label").filter({ hasText: "Folder" }).locator("input");
    const bodyField = draftDialog.locator("label").filter({ hasText: "Body" }).locator("textarea");
    await expect(titleField).toHaveValue("Storage review cadence");
    await expect(folderField).toHaveValue("AI Brain/Operations");
    await expect(bodyField).toHaveValue(/\[\[Local-first architecture\]\]/);
    await draftDialog.getByRole("button", { name: "Create note", exact: true }).click();
    await expect(page.locator(".toast-notification")).toContainText("Note created in AI Brain/Operations");

    const stored = await page.evaluate(() => {
      const data = window.api.getCachedData();
      const note = data.notes.find((item) => item.name === "Storage review cadence");
      const folder = data.folders.find((item) => item.name === "Operations");
      const root = folder ? data.folders.find((item) => item.id === folder.parentId) : null;
      return { note: note ?? null, folder: folder ?? null, root: root ?? null };
    });
    expect(stored.note?.content).toContain("Review the storage decision every quarter");
    expect(stored.note?.folderId).toBe(stored.folder?.id);
    expect(stored.root?.name).toBe("AI Brain");
    await expect
      .poll(() => page.locator(".sb-header-meta").textContent(), { timeout: 30000 })
      .toMatch(/3 docs ·/);

    // Knowledge expansion: a note is rewritten from its related notes, but
    // only after a diff review and with the base-hash guard.
    await page.getByRole("button", { name: "Expand a note" }).click();
    const expandDialog = page.getByRole("dialog", { name: "Expand a note" });
    await expect(expandDialog).toBeVisible();
    await expandDialog.locator("select").selectOption({ label: "Local-first architecture" });
    await expandDialog.getByRole("button", { name: "Expand", exact: true }).click();
    await expect(page.locator(".toast-notification")).toContainText(
      "Expansion ready in Review with a diff",
    );

    await nav.getByRole("button", { name: /Review/ }).click();
    const expansionCard = page
      .locator(".sb-review-card")
      .filter({ hasText: "Expand “Local-first architecture”" })
      .first();
    await expect(expansionCard).toBeVisible();
    await expansionCard.getByRole("button", { name: "Review diff" }).click();
    const reviewDialog = page.getByRole("dialog", { name: "Review research update" });
    await expect(reviewDialog).toBeVisible();
    await expect(reviewDialog.locator(".sb-diff-line.is-add").first()).toBeVisible();
    await reviewDialog.getByRole("button", { name: "Apply update" }).click();
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const note = window.api.getCachedData().notes.find((item) => item.name === "Local-first architecture");
            return note?.content ?? "";
          }),
        { timeout: 15000 },
      )
      .toContain("Expanded from related notes");

    // Automatic pipeline: the missing-note gap is accepted without a click,
    // its brief runs on its own, and only an append-only diff is prepared.
    await page.getByRole("link", { name: /All Notes/ }).click();
    await createNote(
      page,
      "Retention policy",
      "Snapshots stay encrypted on this device. See [[Retention window]] for the open question about pruning.",
      "Retention window",
    );
    const nav2 = await goToBrain(page);
    await page.getByRole("button", { name: "Knowledge workspace settings" }).click();
    const ollamaSwitch = page.getByRole("switch", { name: "Enable Ollama" });
    if ((await ollamaSwitch.getAttribute("aria-checked")) !== "true") await ollamaSwitch.click();
    await expect(ollamaSwitch).toHaveAttribute("aria-checked", "true");
    const ollamaEndpoint = page
      .locator(".sb-ai-card")
      .filter({ hasText: "Ollama" })
      .locator("label")
      .filter({ hasText: "Endpoint" })
      .locator("input");
    if ((await ollamaEndpoint.inputValue()) !== url) await ollamaEndpoint.fill(url);

    // Leaving and returning must keep the provider switch and endpoint.
    await page.getByRole("link", { name: /All Notes/ }).click();
    await goToBrain(page);
    await page.getByRole("button", { name: "Knowledge workspace settings" }).click();
    await expect(page.getByRole("switch", { name: "Enable Ollama" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await expect(
      page
        .locator(".sb-ai-card")
        .filter({ hasText: "Ollama" })
        .locator("label")
        .filter({ hasText: "Endpoint" })
        .locator("input"),
    ).toHaveValue(url);

    await expect
      .poll(() => page.locator(".sb-header-meta").textContent(), { timeout: 30000 })
      .toMatch(/4 docs ·/);

    await nav2.getByRole("button", { name: /Agents/ }).click();
    await page.getByRole("button", { name: "Run all agents" }).click();
    await page.getByRole("switch", { name: "Auto-triage safe suggestions" }).click();

    await nav2.getByRole("button", { name: /Research/ }).click();
    await expect(page.getByText(/Missing note/).first()).toBeVisible({ timeout: 30000 });
    const noteAfterTriage = await page.evaluate(() =>
      window.api.getCachedData().notes.find((item) => item.name === "Retention policy"),
    );
    expect(noteAfterTriage?.content).toContain("Retention window");

    await nav2.getByRole("button", { name: /Agents/ }).click();
    const researchSwitch = page.getByRole("switch", { name: "Run research briefs" });
    await researchSwitch.click();
    await expect(researchSwitch).toHaveAttribute("aria-checked", "true");

    // Automatic research only appends to notes that already live in AI Brain.
    await expect
      .poll(
        () =>
          page.evaluate(() =>
            window.api
              .getCachedData()
              .notes.some((note) => (note.content ?? "").includes("## Research update")),
          ),
        { timeout: 60000 },
      )
      .toBe(true);
    const applied = await page.evaluate(() => {
      const data = window.api.getCachedData();
      const note = data.notes.find((item) => (item.content ?? "").includes("## Research update"));
      const chain = [];
      let folder = data.folders.find((item) => item.id === note?.folderId);
      while (folder) {
        chain.push(folder.name);
        folder = data.folders.find((item) => item.id === folder.parentId);
      }
      const origin = data.notes.find((item) => item.name === "Retention policy");
      return { chain, origin: origin?.content ?? "" };
    });
    expect(applied.chain).toContain("AI Brain");
    expect(applied.origin).not.toContain("## Research update");

    // Automatic ideas: the model's draft becomes a real note and folder on its own.
    await nav2.getByRole("button", { name: /Agents/ }).click();
    await page.getByRole("switch", { name: "Generate idea notes" }).click();
    await expect
      .poll(
        () =>
          page.evaluate(() =>
            window.api.getCachedData().notes.some((note) => note.name === "Retention pruning checklist"),
          ),
        { timeout: 60000 },
      )
      .toBe(true);
    const ideaNote = await page.evaluate(() => {
      const data = window.api.getCachedData();
      const note = data.notes.find((item) => item.name === "Retention pruning checklist");
      const folder = note ? data.folders.find((item) => item.id === note.folderId) : null;
      const root = folder ? data.folders.find((item) => item.id === folder.parentId) : null;
      return { content: note?.content ?? "", folder: folder?.name ?? "", root: root?.name ?? "" };
    });
    expect(ideaNote.content).toContain("Confirm who signs off the quarterly review");
    expect(ideaNote.folder).toBe("Ideas");
    expect(ideaNote.root).toBe("AI Brain");

    // Concept folders: four user notes sharing a term become a folder inside AI Brain.
    await page.getByRole("link", { name: /All Notes/ }).click();
    for (const suffix of ["alpha", "beta", "gamma", "delta"]) {
      await createNote(
        page,
        `Zephyr ${suffix}`,
        "Zephyr quintessence harmonization keeps this pipeline reproducible. Zephyr quintessence harmonization runs are reproducible.",
        "Zephyr quintessence",
      );
    }
    const nav3 = await goToBrain(page);
    await expect
      .poll(
        async () => {
          const text = await page.locator(".sb-header-meta").textContent();
          const match = text?.match(/(\d+) docs/);
          return match ? Number(match[1]) : 0;
        },
        { timeout: 60000 },
      )
      .toBeGreaterThanOrEqual(9);
    await nav3.getByRole("button", { name: /Agents/ }).click();
    const triageSwitch = page.getByRole("switch", { name: "Auto-triage safe suggestions" });
    if ((await triageSwitch.getAttribute("aria-checked")) !== "true") await triageSwitch.click();
    await expect(triageSwitch).toHaveAttribute("aria-checked", "true");
    const plannerSwitch = page.getByRole("switch", { name: "Planner sweep" });
    if ((await plannerSwitch.getAttribute("aria-checked")) !== "true") await plannerSwitch.click();
    await page.getByRole("button", { name: "Run all agents" }).click();

    // Planner: the model writes the plan and it lands inside AI Brain/Plans.
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const data = window.api.getCachedData();
            const note = data.notes.find(
              (item) =>
                item.name.startsWith("Plan — ") &&
                (item.content ?? "").includes("Retention sign-off"),
            );
            if (!note) return false;
            const folder = data.folders.find((item) => item.id === note.folderId);
            const root = folder ? data.folders.find((item) => item.id === folder.parentId) : null;
            return folder?.name === "Plans" && root?.name === "AI Brain";
          }),
        { timeout: 60000 },
      )
      .toBe(true);

    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const data = window.api.getCachedData();
            const root = data.folders.find((folder) => folder.name === "AI Brain");
            return data.folders.some((folder) => {
              if (folder.parentId !== root?.id) return false;
              return data.notes.some(
                (note) =>
                  note.folderId === folder.id &&
                  note.name.startsWith("Concept —") &&
                  (note.content ?? "").includes("[[Zephyr alpha]]"),
              );
            });
          }),
        { timeout: 60000 },
      )
      .toBe(true);
    const concept = await page.evaluate(() => {
      const data = window.api.getCachedData();
      const root = data.folders.find((folder) => folder.name === "AI Brain");
      let folder = null;
      let note = null;
      for (const candidate of data.folders) {
        if (candidate.parentId !== root?.id) continue;
        const match = data.notes.find(
          (item) =>
            item.folderId === candidate.id &&
            item.name.startsWith("Concept —") &&
            (item.content ?? "").includes("[[Zephyr alpha]]"),
        );
        if (match) {
          folder = candidate;
          note = match;
          break;
        }
      }
      const userNotes = data.notes.filter((item) => item.name.startsWith("Zephyr "));
      return {
        folder: folder?.name ?? "",
        parentId: folder?.parentId ?? null,
        rootId: root?.id ?? null,
        body: note?.content ?? "",
        userFolders: userNotes.map((item) => item.folderId ?? null),
        userBodies: userNotes.map((item) => item.content ?? ""),
      };
    });
    expect(concept.folder.length).toBeGreaterThan(0);
    expect(concept.parentId).toBe(concept.rootId);
    expect(concept.body).toContain("[[Zephyr alpha]]");
    // The user's own notes are never moved or rewritten by the automatic pass.
    expect(concept.userFolders.every((folderId) => folderId === null)).toBe(true);
    expect(concept.userBodies.every((body) => body.includes("Zephyr quintessence"))).toBe(true);

    expect(pageErrors).toEqual([]);
  } finally {
    if (app) await app.close();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(profileDir, { recursive: true, force: true });
  }
});
