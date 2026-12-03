/**
 * Builds the local knowledge index: weighted BM25F fields, passage chunks,
 * RAKE-style concepts, related documents and health metrics. No network.
 */

import {
  chunkDocument,
  contentTokens,
  countWords,
  fold,
  inspectDocument,
  isStopword,
  markdownToPlain,
  tokenize,
  words,
} from "./text";
import type {
  Concept,
  ConceptKind,
  DocChunk,
  KnowledgeDoc,
  KnowledgeHealth,
  KnowledgeIndex,
  Relation,
} from "./types";

const K1 = 1.2;
const B = 0.75;
const MAX_POSTING = 400;
const MAX_CONCEPTS = 90;
const MAX_RELATIONS = 8;
const MIN_RELATION_SCORE = 0.12;

const TECH_TERMS: [string, string][] = [
  ["javascript", "JavaScript"], ["typescript", "TypeScript"], ["react", "React"],
  ["electron", "Electron"], ["node.js", "Node.js"], ["nodejs", "Node.js"],
  ["python", "Python"], ["rust", "Rust"], ["golang", "Go"], ["java", "Java"],
  ["kotlin", "Kotlin"], ["swift", "Swift"], ["php", "PHP"], ["ruby", "Ruby"],
  ["docker", "Docker"], ["kubernetes", "Kubernetes"], ["terraform", "Terraform"],
  ["postgresql", "PostgreSQL"], ["postgres", "PostgreSQL"], ["mysql", "MySQL"],
  ["sqlite", "SQLite"], ["mongodb", "MongoDB"], ["redis", "Redis"],
  ["prisma", "Prisma"], ["graphql", "GraphQL"], ["rest api", "REST API"],
  ["grpc", "gRPC"], ["websocket", "WebSocket"], ["git", "Git"],
  ["github", "GitHub"], ["gitlab", "GitLab"], ["linux", "Linux"],
  ["windows", "Windows"], ["macos", "macOS"], ["ollama", "Ollama"],
  ["openai", "OpenAI"], ["anthropic", "Anthropic"], ["freebuff", "Freebuff"],
  ["obsidian", "Obsidian"], ["markdown", "Markdown"], ["css", "CSS"],
  ["html", "HTML"], ["sql", "SQL"], ["api", "API"], ["mcp", "MCP"],
  ["rag", "RAG"], ["embedding", "Embeddings"], ["embeddings", "Embeddings"],
  ["vector database", "Vector database"], ["llm", "LLM"], ["llms", "LLMs"],
  ["machine learning", "Machine learning"], ["deep learning", "Deep learning"],
  ["next.js", "Next.js"], ["vite", "Vite"], ["tailwind", "Tailwind CSS"],
  ["webpack", "Webpack"], ["esbuild", "esbuild"], ["playwright", "Playwright"],
  ["jest", "Jest"], ["vitest", "Vitest"], ["pytest", "pytest"],
  ["ubuntu", "Ubuntu"], ["debian", "Debian"], ["arch linux", "Arch Linux"],
  ["stripe", "Stripe"], ["supabase", "Supabase"], ["firebase", "Firebase"],
  ["aws", "AWS"], ["azure", "Azure"], ["gcp", "GCP"], ["cloudflare", "Cloudflare"],
  ["render", "Render"], ["vercel", "Vercel"], ["nginx", "Nginx"],
  ["http", "HTTP"], ["https", "HTTPS"], ["json", "JSON"], ["yaml", "YAML"],
  ["xml", "XML"], ["regex", "Regex"], ["ci/cd", "CI/CD"], ["devops", "DevOps"],
];

const EMPTY_HEALTH: KnowledgeHealth = {
  notes: 0,
  sources: 0,
  words: 0,
  concepts: 0,
  relations: 0,
  connected: 0,
  coverage: 0,
  completeness: 0,
};

interface PhraseStats {
  key: string;
  labels: Map<string, number>;
  docIds: Set<string>;
  mentions: number;
  score: number;
}

function emptyIndex(): KnowledgeIndex {
  return {
    docs: [],
    byId: new Map(),
    chunks: [],
    chunksByDoc: new Map(),
    conceptsByDoc: new Map(),
    concepts: new Map(),
    relations: new Map(),
    docsByConcept: new Map(),
    idf: new Map(),
    docTermCounts: new Map(),
    docLengths: new Map(),
    avgDocLength: 0,
    health: { ...EMPTY_HEALTH },
    builtAt: Date.now(),
    tagIndex: new Map(),
  };
}

function addWeighted(counts: Map<string, number>, tokens: string[], weight: number) {
  for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + weight);
}

/** RAKE: candidate runs between stopwords, scored by word degree / frequency. */
function extractPhrases(doc: KnowledgeDoc, stats: Map<string, PhraseStats>) {
  const plain = markdownToPlain(doc.text);
  const sentences = plain.split(/(?<=[.!?])\s+|\n+/);
  const local = new Map<string, { score: number; label: string; mentions: number }>();

  for (const sentence of sentences) {
    const raw = words(sentence);
    if (raw.length === 0) continue;
    const folded = raw.map((word) => fold(word));
    const freq = new Map<string, number>();
    const degree = new Map<string, number>();
    const runs: { words: string[]; raw: string[] }[] = [];
    let run: string[] = [];
    let runRaw: string[] = [];

    const flush = () => {
      if (run.length >= 1 && run.length <= 4) runs.push({ words: [...run], raw: [...runRaw] });
      run = [];
      runRaw = [];
    };

    for (let i = 0; i < folded.length; i++) {
      const token = folded[i];
      const clean = token.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "");
      if (!clean || isStopword(clean) || clean.length < 2 || /^\d+$/.test(clean)) {
        flush();
        continue;
      }
      run.push(clean);
      runRaw.push(raw[i].replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""));
      if (run.length > 4) {
        run.shift();
        runRaw.shift();
      }
    }
    flush();

    for (const candidate of runs) {
      for (let i = 0; i < candidate.words.length; i++) {
        freq.set(candidate.words[i], (freq.get(candidate.words[i]) ?? 0) + 1);
        degree.set(
          candidate.words[i],
          (degree.get(candidate.words[i]) ?? 0) + Math.max(1, candidate.words.length - 1),
        );
      }
    }

    for (const candidate of runs) {
      const key = candidate.words.join(" ");
      if (key.length < 4) continue;
      if (!candidate.words.some((word) => word.length >= 3)) continue;
      let score = 0;
      for (const word of candidate.words) {
        score += (degree.get(word) ?? 1) / Math.max(1, freq.get(word) ?? 1);
      }
      score *= Math.log(1 + candidate.words.length);
      const label = candidate.raw.join(" ").trim();
      if (!label) continue;
      const current = local.get(key);
      if (current) {
        current.score += score;
        current.mentions += 1;
        if (label.length > current.label.length) current.label = label;
      } else {
        local.set(key, { score, label, mentions: 1 });
      }
    }
  }

  const sorted = [...local.entries()].sort((a, b) => b[1].score - a[1].score).slice(0, 10);
  for (const [key, value] of sorted) {
    const existing = stats.get(key);
    if (existing) {
      existing.docIds.add(doc.id);
      existing.mentions += value.mentions;
      existing.score += value.score;
      existing.labels.set(value.label, (existing.labels.get(value.label) ?? 0) + 1);
    } else {
      stats.set(key, {
        key,
        labels: new Map([[value.label, 1]]),
        docIds: new Set([doc.id]),
        mentions: value.mentions,
        score: value.score,
      });
    }
  }
}

function bestLabel(labels: Map<string, number>): string {
  let best = "";
  let bestCount = 0;
  for (const [label, count] of labels) {
    const capitalised = /^[A-ZÁÉÍÓÚÑ]/.test(label) ? 1 : 0;
    const score = count * 2 + capitalised;
    if (score > bestCount) {
      best = label;
      bestCount = score;
    }
  }
  return best;
}

function conceptKind(key: string, docTitles: Set<string>, folderNames: Set<string>): ConceptKind {
  if (key.startsWith("tag:")) return "tag";
  if (key.startsWith("tech:")) return "technology";
  if (key.startsWith("folder:")) return "project";
  return docTitles.has(key) || folderNames.has(key) ? "project" : "concept";
}

export interface BuildIndexOptions {
  isCancelled?: () => boolean;
  onProgress?: (done: number, total: number) => void;
}

export function buildIndex(docs: KnowledgeDoc[], options: BuildIndexOptions = {}): KnowledgeIndex | null {
  if (docs.length === 0) return emptyIndex();

  const index = emptyIndex();
  index.docs = docs;
  const df = new Map<string, number>();
  const postings = new Map<string, string[]>();
  const phraseStats = new Map<string, PhraseStats>();
  const docTitles = new Set<string>();
  const folderNames = new Set<string>();
  let totalLength = 0;

  for (const doc of docs) {
    docTitles.add(fold(doc.title));
    if (doc.folder) folderNames.add(fold(doc.folder.split("/").pop() ?? doc.folder));
  }

  const total = docs.length;
  docs.forEach((doc, position) => {
    if (options.isCancelled?.()) return;
    index.byId.set(doc.id, doc);

    const body = markdownToPlain(doc.text);
    const counts = new Map<string, number>();
    addWeighted(counts, tokenize(doc.title), 3);
    addWeighted(counts, doc.tags.flatMap((tag) => tokenize(tag)), 4);
    addWeighted(counts, tokenize(body), 1);

    const length = [...counts.values()].reduce((sum, value) => sum + value, 0);
    index.docTermCounts.set(doc.id, counts);
    index.docLengths.set(doc.id, Math.max(1, length));
    totalLength += Math.max(1, length);

    for (const token of counts.keys()) {
      df.set(token, (df.get(token) ?? 0) + 1);
      const list = postings.get(token);
      if (list) {
        if (list.length < MAX_POSTING) list.push(doc.id);
      } else {
        postings.set(token, [doc.id]);
      }
    }

    for (const tag of doc.tags) {
      const key = fold(tag);
      if (!key) continue;
      const list = index.tagIndex.get(key) ?? [];
      list.push(doc.id);
      index.tagIndex.set(key, list);
    }

    const drafts = chunkDocument(doc.text);
    drafts.forEach((draft, chunkIndex) => {
      const tokens = tokenize(draft.text);
      const termCounts = new Map<string, number>();
      for (const token of tokens) termCounts.set(token, (termCounts.get(token) ?? 0) + 1);
      const chunk: DocChunk = {
        id: `${doc.id}#${chunkIndex}`,
        docId: doc.id,
        index: chunkIndex,
        heading: draft.heading,
        text: draft.text,
        tokens,
        termCounts,
      };
      index.chunks.push(chunk);
      const docChunks = index.chunksByDoc.get(doc.id);
      if (docChunks) docChunks.push(chunk);
      else index.chunksByDoc.set(doc.id, [chunk]);
    });

    extractPhrases(doc, phraseStats);

    if (position % 40 === 0) options.onProgress?.(position, total);
  });

  if (options.isCancelled?.()) return null;
  options.onProgress?.(total, total);

  const n = docs.length;
  for (const [token, value] of df) {
    index.idf.set(token, Math.log(1 + (n - value + 0.5) / (value + 0.5)));
  }
  index.avgDocLength = totalLength / Math.max(1, n);

  // ---- Concepts -----------------------------------------------------------
  const assign = (key: string, label: string, kind: ConceptKind, docIds: Set<string>, mentions: number, score: number) => {
    if (docIds.size === 0) return;
    const concept: Concept = {
      id: key,
      label,
      kind,
      docIds: [...docIds],
      mentions,
    };
    index.concepts.set(key, concept);
    const reverse = index.docsByConcept.get(key) ?? [];
    index.docsByConcept.set(key, reverse.concat([...docIds]));
    // Score is kept in a side map through a symbol-free convention: stored on first use.
    conceptScores.set(key, score);
  };
  const conceptScores = new Map<string, number>();

  for (const stat of phraseStats.values()) {
    if (stat.docIds.size < 2 && stat.score < 6) continue;
    const label = bestLabel(stat.labels);
    if (!label || label.length < 3) continue;
    if (/^\d+$/.test(label)) continue;
    const specificity = Math.log(1 + n / (1 + stat.docIds.size));
    const score = stat.score * (0.6 + specificity) * Math.min(3, stat.mentions);
    const kind = conceptKind(stat.key, docTitles, folderNames);
    assign(`phrase:${stat.key}`, label, kind, stat.docIds, stat.mentions, score);
  }

  for (const doc of docs) {
    const haystack = fold(`${doc.title} ${doc.text}`);
    for (const [term, label] of TECH_TERMS) {
      if (!haystack.includes(term)) continue;
      const key = `tech:${fold(label)}`;
      const existing = index.concepts.get(key);
      if (existing) {
        if (!existing.docIds.includes(doc.id)) {
          existing.docIds.push(doc.id);
          existing.mentions += 1;
          index.docsByConcept.get(key)?.push(doc.id);
        }
        conceptScores.set(key, (conceptScores.get(key) ?? 0) + 3);
      } else {
        assign(key, label, "technology", new Set([doc.id]), 1, 3);
      }
    }
    for (const tag of doc.tags) {
      const key = `tag:${fold(tag)}`;
      const existing = index.concepts.get(key);
      if (existing) {
        if (!existing.docIds.includes(doc.id)) {
          existing.docIds.push(doc.id);
          existing.mentions += 1;
          index.docsByConcept.get(key)?.push(doc.id);
        }
      } else {
        assign(key, tag, "tag", new Set([doc.id]), 1, 4);
      }
    }
    if (doc.folder) {
      const name = doc.folder.split("/").filter(Boolean).pop() ?? doc.folder;
      if (name) {
        const key = `folder:${fold(name)}`;
        const existing = index.concepts.get(key);
        if (existing) {
          if (!existing.docIds.includes(doc.id)) {
            existing.docIds.push(doc.id);
            existing.mentions += 1;
          }
        } else {
          assign(key, name, "project", new Set([doc.id]), 1, 2);
        }
      }
    }
  }

  const rankedConcepts = [...index.concepts.entries()]
    .map(([key, concept]) => ({
      key,
      concept,
      weight:
        (conceptScores.get(key) ?? 1) *
        Math.log(2 + concept.docIds.length) *
        (concept.kind === "tag" ? 1.35 : concept.kind === "technology" ? 1.2 : 1),
    }))
    .sort((a, b) => b.weight - a.weight || a.concept.label.localeCompare(b.concept.label))
    .slice(0, MAX_CONCEPTS);

  const keptConcepts = new Map<string, Concept>();
  const keptDocsByConcept = new Map<string, string[]>();
  for (const { key, concept } of rankedConcepts) {
    keptConcepts.set(key, concept);
    keptDocsByConcept.set(key, concept.docIds);
  }
  index.concepts = keptConcepts;
  index.docsByConcept = keptDocsByConcept;

  const conceptEntries = [...keptConcepts.values()];
  for (const doc of docs) {
    const ids = conceptEntries
      .filter((concept) => concept.docIds.includes(doc.id))
      .sort((a, b) => (conceptScores.get(b.id) ?? 0) - (conceptScores.get(a.id) ?? 0))
      .slice(0, 10)
      .map((concept) => concept.id);
    index.conceptsByDoc.set(doc.id, ids);
  }

  // ---- Related documents (cosine over high-signal terms) -------------------
  const norms = new Map<string, number>();
  for (const doc of docs) {
    const counts = index.docTermCounts.get(doc.id) ?? new Map();
    let sum = 0;
    for (const [token, value] of counts) {
      const idf = index.idf.get(token) ?? 0;
      sum += (value * idf) ** 2;
    }
    norms.set(doc.id, Math.sqrt(sum) || 1);
  }

  const topTerms = new Map<string, string[]>();
  for (const doc of docs) {
    const counts = index.docTermCounts.get(doc.id) ?? new Map();
    const ranked = [...counts.entries()]
      .map(([token, value]) => ({
        token,
        weight: value * (index.idf.get(token) ?? 0),
        df: df.get(token) ?? 0,
      }))
      .filter((entry) => entry.df >= 2 && entry.df <= Math.max(20, n * 0.6))
      .sort((a, b) => b.weight - a.weight)
      .slice(0, 12);
    topTerms.set(doc.id, ranked.map((entry) => entry.token));
  }

  const pairScores = new Map<string, Map<string, { shared: string[]; score: number }>>();
  for (const doc of docs) {
    const tokens = topTerms.get(doc.id) ?? [];
    const candidates = new Map<string, string[]>();
    for (const token of tokens) {
      const list = postings.get(token) ?? [];
      if (list.length > MAX_POSTING) continue;
      for (const other of list) {
        if (other === doc.id) continue;
        const shared = candidates.get(other) ?? [];
        shared.push(token);
        candidates.set(other, shared);
      }
    }
    const countsA = index.docTermCounts.get(doc.id) ?? new Map();
    const normA = norms.get(doc.id) ?? 1;
    const relations: Relation[] = [];
    for (const [other, shared] of candidates) {
      if (shared.length < 2) continue;
      const countsB = index.docTermCounts.get(other) ?? new Map();
      let dot = 0;
      for (const token of shared) {
        const idf = index.idf.get(token) ?? 0;
        dot += (countsA.get(token) ?? 0) * idf * (countsB.get(token) ?? 0) * idf;
      }
      const score = dot / (normA * (norms.get(other) ?? 1));
      if (score < MIN_RELATION_SCORE) continue;
      relations.push({ sourceId: doc.id, targetId: other, score, shared: shared.slice(0, 5) });
    }
    relations.sort((a, b) => b.score - a.score);
    const top = relations.slice(0, MAX_RELATIONS);
    if (top.length) index.relations.set(doc.id, top);

    for (const relation of top) {
      const bucket = pairScores.get(doc.id) ?? new Map();
      bucket.set(relation.targetId, { shared: relation.shared, score: relation.score });
      pairScores.set(doc.id, bucket);
    }
  }

  // ---- Health -------------------------------------------------------------
  const uniquePairs = new Set<string>();
  for (const [source, relations] of index.relations) {
    for (const relation of relations) {
      uniquePairs.add([source, relation.targetId].sort().join("|"));
    }
  }
  const notes = docs.filter((doc) => doc.kind === "note");
  const connectedDocs = docs.filter(
    (doc) => (index.relations.get(doc.id)?.length ?? 0) > 0,
  ).length;
  const docsWithConcept = docs.filter((doc) => (index.conceptsByDoc.get(doc.id)?.length ?? 0) > 0).length;
  const completeness =
    notes.length === 0
      ? 0
      : notes.reduce((sum, doc) => sum + inspectDocument(doc.text).completeness, 0) / notes.length;

  index.health = {
    notes: notes.length,
    sources: docs.length - notes.length,
    words: docs.reduce((sum, doc) => sum + countWords(doc.text), 0),
    concepts: index.concepts.size,
    relations: uniquePairs.size,
    connected: docs.length ? connectedDocs / docs.length : 0,
    coverage: docs.length ? docsWithConcept / docs.length : 0,
    completeness,
  };
  index.builtAt = Date.now();
  return index;
}
