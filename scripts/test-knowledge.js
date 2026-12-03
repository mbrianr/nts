#!/usr/bin/env node
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const esbuild = require("esbuild");

const root = path.resolve(__dirname, "..");
const testDir = path.join(root, "tests", "second-brain");
const files = fs
  .readdirSync(testDir)
  .filter((file) => file.endsWith(".test.ts"))
  .sort();

if (files.length === 0) {
  console.error("No knowledge tests found.");
  process.exit(1);
}

const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "nts-knowledge-tests-"));
const bundles = [];

try {
  for (const file of files) {
    const outfile = path.join(outDir, file.replace(/\.ts$/, ".cjs"));
    esbuild.buildSync({
      entryPoints: [path.join(testDir, file)],
      bundle: true,
      platform: "node",
      format: "cjs",
      target: "node20",
      outfile,
      logLevel: "silent",
    });
    bundles.push(outfile);
  }

  console.log(`Running ${bundles.length} knowledge test bundle(s) with node:test…`);
  const result = spawnSync(process.execPath, ["--test", ...bundles], {
    cwd: root,
    stdio: "inherit",
  });
  if (result.error) {
    console.error(result.error);
    process.exit(1);
  }
  process.exit(result.status ?? 1);
} finally {
  fs.rmSync(outDir, { recursive: true, force: true });
}
