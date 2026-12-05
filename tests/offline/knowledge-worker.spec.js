const { test, expect, _electron } = require("@playwright/test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

test("the knowledge worker reuses its cache between edits", async () => {
  test.setTimeout(60000);
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "nts-knowledge-worker-"));
  let app;
  try {
    app = await _electron.launch({
      args: [".", "--no-sandbox", `--user-data-dir=${profileDir}`],
      timeout: 30000,
    });
    const page = await app.firstWindow();
    await page.waitForLoadState("domcontentloaded");

    const stats = await page.evaluate(async () => {
      const docs = [
        {
          id: "note:1",
          kind: "note",
          title: "Alpha",
          text: "alpha alpha alpha alpha",
          tags: [],
          folder: "Research",
          createdAt: 1,
          updatedAt: 1,
          wordCount: 4,
        },
        {
          id: "note:2",
          kind: "note",
          title: "Beta",
          text: "beta beta beta beta",
          tags: [],
          folder: "Notes",
          createdAt: 1,
          updatedAt: 1,
          wordCount: 4,
        },
      ];
      const edited = [
        { ...docs[0], text: "alpha alpha alpha alpha zeta zeta", updatedAt: 2 },
        docs[1],
      ];
      const worker = new Worker("knowledge-worker.js", { type: "module" });
      const run = (nextDocs) =>
        new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("worker timeout")), 10000);
          worker.onmessage = (event) => {
            const data = event.data;
            if (data.type === "progress") return;
            clearTimeout(timer);
            if (data.type === "done") resolve(data);
            else reject(new Error(data.error || "worker error"));
          };
          worker.onerror = (event) => {
            clearTimeout(timer);
            reject(new Error(event.message || "worker error"));
          };
          worker.postMessage({ docs: nextDocs });
        });

      try {
        const first = await run(docs);
        const second = await run(edited);
        return {
          firstReused: first.reused,
          secondReused: second.reused,
          secondRebuilt: second.rebuilt,
          secondAffected: second.affected,
        };
      } finally {
        worker.terminate();
      }
    });

    expect(stats.firstReused).toBe(0);
    expect(stats.secondReused).toBe(1);
    expect(stats.secondRebuilt).toBe(1);
    expect(stats.secondAffected).toBe(1);
  } finally {
    if (app) await app.close();
    fs.rmSync(profileDir, { recursive: true, force: true });
  }
});
