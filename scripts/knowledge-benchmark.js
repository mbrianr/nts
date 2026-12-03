#!/usr/bin/env node
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const esbuild = require("esbuild");

const root = path.resolve(__dirname, "..");
const entry = path.join(root, "tests", "second-brain", "benchmark.ts");
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "nts-knowledge-bench-"));
const outfile = path.join(outDir, "benchmark.cjs");

try {
  esbuild.buildSync({
    entryPoints: [entry],
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node20",
    outfile,
    logLevel: "silent",
  });
  require(outfile);
} finally {
  fs.rmSync(outDir, { recursive: true, force: true });
}
