import { buildIndexIncremental } from "../../src/renderer/second-brain/indexer";
import { answerLocally, search } from "../../src/renderer/second-brain/retrieval";
import { buildCorpus } from "./fixtures";

const noteCount = Math.max(1, Number(process.env.KNOWLEDGE_BENCH_NOTES || 1_000));
const docs = buildCorpus(noteCount);

const buildStarted = performance.now();
const firstBuild = buildIndexIncremental(docs, null);
const buildMs = performance.now() - buildStarted;
if (!firstBuild) {
  throw new Error("Index build returned null.");
}
const index = firstBuild.index;

const queries = [
  "local-first storage encryption snapshots",
  "BM25 retrieval citations passages",
  "research proposals diff approval",
  "TypeScript React Electron components",
  "Ollama embeddings loopback",
  "knowledge graph concepts relations",
  "offline sync queue conflicts",
  "Playwright acceptance benchmark",
];

const searchStarted = performance.now();
let hits = 0;
for (const query of queries) {
  for (let run = 0; run < 5; run++) {
    const results = search(index, query, { limit: 8 });
    hits += results.length;
    if (run === 0) answerLocally(query, results);
  }
}
const searchMs = performance.now() - searchStarted;
const memoryMb = process.memoryUsage().heapUsed / (1024 * 1024);

const changedDocs = docs.map((doc, position) =>
  position === 0 ? { ...doc, text: `${doc.text}\n\nAn incremental benchmark paragraph.` } : doc,
);
const incrementalStarted = performance.now();
const incrementalBuild = buildIndexIncremental(changedDocs, firstBuild.state);
const incrementalMs = performance.now() - incrementalStarted;
if (!incrementalBuild) {
  throw new Error("Incremental index build returned null.");
}

const measured = {
  notes: index.docs.length,
  chunks: index.chunks.length,
  concepts: index.concepts.size,
  relations: index.health.relations,
  buildMs: Number(buildMs.toFixed(1)),
  incrementalBuildMs: Number(incrementalMs.toFixed(1)),
  incrementalReused: incrementalBuild.reused,
  incrementalRebuilt: incrementalBuild.rebuilt,
  incrementalAffected: incrementalBuild.affected,
  incrementalConceptsAffected: incrementalBuild.conceptsAffected,
  searches: queries.length * 5,
  searchMsPerQuery: Number((searchMs / (queries.length * 5)).toFixed(2)),
  hits,
  heapUsedMB: Number(memoryMb.toFixed(1)),
};

// Set after measuring 1k/10k synthetic notes locally. Buildup is in a worker in
// the app; these are deliberately loose headroom budgets, not speed promises.
const budget =
  noteCount <= 1_000
    ? { buildMs: 5_000, searchMsPerQuery: 100, heapUsedMB: 256 }
    : noteCount <= 10_000
      ? { buildMs: 30_000, searchMsPerQuery: 250, heapUsedMB: 1_024 }
      : { buildMs: 120_000, searchMsPerQuery: 1_000, heapUsedMB: 2_048 };
const withinBudget =
  measured.buildMs <= budget.buildMs &&
  measured.searchMsPerQuery <= budget.searchMsPerQuery &&
  measured.heapUsedMB <= budget.heapUsedMB;

console.log(
  JSON.stringify(
    {
      ...measured,
      budget,
      withinBudget,
      limits: {
        maxStoreMB: 25,
        maxDiffNoteChars: 120_000,
        maxResearchContextChars: 6_000,
        maxSourceChars: 400_000,
      },
      note: "Synthetic corpus; local machine only. Full-build budgets are headroom after measuring this machine, not a speed promise. Incremental timing changes one note and reuses the rest by content hash.",
    },
    null,
    2,
  ),
);
if (!withinBudget && process.env.KNOWLEDGE_BENCH_ENFORCE === "1") process.exitCode = 1;
