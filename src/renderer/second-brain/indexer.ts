/**
 * Builds the local knowledge index: weighted BM25F fields, passage chunks,
 * RAKE-style concepts, related documents and health metrics. No network.
 */

import { EMBEDDING_MODEL, embedDocument } from "./embeddings";
import { hashText } from "./ids";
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
  ["openai", "OpenAI"], ["anthropic", "Anthropic"],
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
    embeddings: new Map(),
    embeddingModel: EMBEDDING_MODEL,
    remoteEmbeddings: new Map(),
    remoteEmbeddingModel: "",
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

export interface DocAnalysis {
  fingerprint: string;
  termCounts: Map<string, number>;
  length: number;
  embedding: Float32Array;
  chunks: DocChunk[];
  phrases: Map<string, PhraseStats>;
  techLabels: string[];
}

export type CachedKnowledgeDoc = Pick<KnowledgeDoc, "id" | "title" | "tags" | "folder">;

export interface IncrementalIndexState {
  docIds: string[];
  docsById: Map<string, CachedKnowledgeDoc>;
  relations: Map<string, Relation[]>;
  concepts: Map<string, Concept>;
  conceptsByDoc: Map<string, string[]>;
  cache: Map<string, DocAnalysis>;
  df: Map<string, number>;
  postings: Map<string, string[]>;
  norms: Map<string, number>;
  topTerms: Map<string, string[]>;
  candidates: Map<string, string[]>;
  reverseCandidates: Map<string, Set<string>>;
  phraseStats: Map<string, PhraseStats>;
  conceptCatalog: Map<string, Concept>;
  conceptScores: Map<string, number>;
}

export interface BuildIndexResult {
  index: KnowledgeIndex;
  cache: Map<string, DocAnalysis>;
  reused: number;
  rebuilt: number;
  affected: number;
  conceptsAffected: number;
  state: IncrementalIndexState;
}

function docFingerprint(doc: KnowledgeDoc): string {
  return hashText(
    JSON.stringify({
      id: doc.id,
      kind: doc.kind,
      title: doc.title,
      text: doc.text,
      tags: doc.tags,
      folder: doc.folder ?? "",
      sourceId: doc.sourceId ?? "",
      sourceKind: doc.sourceKind ?? "",
    }),
  );
}

function analyzeDoc(doc: KnowledgeDoc): DocAnalysis {
  const body = markdownToPlain(doc.text);
  const counts = new Map<string, number>();
  addWeighted(counts, tokenize(doc.title), 3);
  addWeighted(counts, doc.tags.flatMap((tag) => tokenize(tag)), 4);
  addWeighted(counts, tokenize(body), 1);
  // The folder path is searchable text: "what is inside projects?" must reach
  // the notes filed there even when the body never repeats the folder name.
  if (doc.folder) addWeighted(counts, tokenize(doc.folder), 2);
  const length = Math.max(
    1,
    [...counts.values()].reduce((sum, value) => sum + value, 0),
  );

  const chunks: DocChunk[] = [];
  chunkDocument(doc.text).forEach((draft, chunkIndex) => {
    const tokens = tokenize(draft.text);
    const termCounts = new Map<string, number>();
    for (const token of tokens) termCounts.set(token, (termCounts.get(token) ?? 0) + 1);
    chunks.push({
      id: `${doc.id}#${chunkIndex}`,
      docId: doc.id,
      index: chunkIndex,
      heading: draft.heading,
      text: draft.text,
      tokens,
      termCounts,
    });
  });

  const phrases = new Map<string, PhraseStats>();
  extractPhrases(doc, phrases);
  const haystack = fold(`${doc.title} ${doc.text}`);
  const techLabels = TECH_TERMS.filter(([term]) => haystack.includes(term)).map(([, label]) => label);

  return {
    fingerprint: docFingerprint(doc),
    termCounts: counts,
    length,
    embedding: embedDocument(doc),
    chunks,
    phrases,
    techLabels,
  };
}

function mergePhrases(target: Map<string, PhraseStats>, source: Map<string, PhraseStats>, docId: string) {
  for (const [key, value] of source) {
    const existing = target.get(key);
    if (existing) {
      existing.docIds.add(docId);
      existing.mentions += value.mentions;
      existing.score += value.score;
      for (const [label, count] of value.labels) {
        existing.labels.set(label, (existing.labels.get(label) ?? 0) + count);
      }
    } else {
      target.set(key, {
        key,
        labels: new Map(value.labels),
        docIds: new Set([docId]),
        mentions: value.mentions,
        score: value.score,
      });
    }
  }
}

interface ConceptBuild {
  phraseStats: Map<string, PhraseStats>;
  catalog: Map<string, Concept>;
  scores: Map<string, number>;
  affected: number;
}

function finalizeConcepts(
  index: KnowledgeIndex,
  docs: KnowledgeDoc[],
  catalog: Map<string, Concept>,
  scores: Map<string, number>,
  previous?: {
    concepts: Map<string, Concept>;
    conceptsByDoc: Map<string, string[]>;
    scores: Map<string, number>;
    marked: Set<string>;
  },
): number {
  const order = new Map(docs.map((doc, position) => [doc.id, position]));
  for (const concept of catalog.values()) {
    concept.docIds.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
  }

  const rankedConcepts = [...catalog.entries()]
    .map(([key, concept]) => ({
      key,
      concept,
      weight:
        (scores.get(key) ?? 1) *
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

  const marked = new Set(previous?.marked ?? []);
  if (previous) {
    const keys = new Set([...previous.concepts.keys(), ...keptConcepts.keys()]);
    for (const key of keys) {
      const oldConcept = previous.concepts.get(key);
      const newConcept = keptConcepts.get(key);
      if (!oldConcept || !newConcept || previous.scores.get(key) !== scores.get(key)) {
        for (const id of oldConcept?.docIds ?? []) marked.add(id);
        for (const id of newConcept?.docIds ?? []) marked.add(id);
      }
    }
  }

  const conceptEntries = [...keptConcepts.values()];
  for (const doc of docs) {
    if (previous && !marked.has(doc.id)) {
      const oldIds = previous.conceptsByDoc.get(doc.id);
      if (oldIds) index.conceptsByDoc.set(doc.id, oldIds);
      continue;
    }
    const ids = conceptEntries
      .filter((concept) => concept.docIds.includes(doc.id))
      .sort((a, b) => (scores.get(b.id) ?? 0) - (scores.get(a.id) ?? 0))
      .slice(0, 10)
      .map((concept) => concept.id);
    index.conceptsByDoc.set(doc.id, ids);
  }
  return previous ? marked.size : docs.length;
}

function applyConcepts(index: KnowledgeIndex, docs: KnowledgeDoc[], analyses: Map<string, DocAnalysis>): ConceptBuild {
  const phraseStats = new Map<string, PhraseStats>();
  for (const doc of docs) {
    const analysis = analyses.get(doc.id);
    if (analysis) mergePhrases(phraseStats, analysis.phrases, doc.id);
  }

  const docTitles = new Set<string>();
  const folderNames = new Set<string>();
  for (const doc of docs) {
    docTitles.add(fold(doc.title));
    if (doc.folder) folderNames.add(fold(doc.folder.split("/").pop() ?? doc.folder));
  }

  const catalog = new Map<string, Concept>();
  const scores = new Map<string, number>();
  const assign = (key: string, label: string, kind: ConceptKind, docIds: Set<string>, mentions: number, score: number) => {
    if (docIds.size === 0) return;
    catalog.set(key, { id: key, label, kind, docIds: [...docIds], mentions });
    scores.set(key, score);
  };

  const n = docs.length;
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
    for (const label of analyses.get(doc.id)?.techLabels ?? []) {
      const key = `tech:${fold(label)}`;
      const existing = catalog.get(key);
      if (existing) {
        if (!existing.docIds.includes(doc.id)) {
          existing.docIds.push(doc.id);
          existing.mentions += 1;
        }
        scores.set(key, (scores.get(key) ?? 0) + 3);
      } else {
        assign(key, label, "technology", new Set([doc.id]), 1, 3);
      }
    }
    for (const tag of doc.tags) {
      const key = `tag:${fold(tag)}`;
      const existing = catalog.get(key);
      if (existing) {
        if (!existing.docIds.includes(doc.id)) {
          existing.docIds.push(doc.id);
          existing.mentions += 1;
        }
      } else {
        assign(key, tag, "tag", new Set([doc.id]), 1, 4);
      }
    }
    if (doc.folder) {
      const name = doc.folder.split("/").filter(Boolean).pop() ?? doc.folder;
      if (name) {
        const key = `folder:${fold(name)}`;
        const existing = catalog.get(key);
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

  const affected = finalizeConcepts(index, docs, catalog, scores);
  return { phraseStats, catalog, scores, affected };
}

function updatePhraseStats(
  previous: Map<string, PhraseStats>,
  changed: Set<string>,
  removed: Set<string>,
  analyses: Map<string, DocAnalysis>,
  previousCache: Map<string, DocAnalysis>,
): Map<string, PhraseStats> {
  const phraseStats = new Map(previous);
  const cloned = new Set<string>();
  const mutable = (key: string) => {
    const current = phraseStats.get(key);
    if (!current) return null;
    if (cloned.has(key)) return current;
    const copy: PhraseStats = {
      key,
      labels: new Map(current.labels),
      docIds: new Set(current.docIds),
      mentions: current.mentions,
      score: current.score,
    };
    phraseStats.set(key, copy);
    cloned.add(key);
    return copy;
  };
  const remove = (docId: string, analysis: DocAnalysis | undefined) => {
    if (!analysis) return;
    for (const [key, value] of analysis.phrases) {
      const stat = mutable(key);
      if (!stat) continue;
      stat.docIds.delete(docId);
      stat.mentions -= value.mentions;
      stat.score -= value.score;
      for (const [label, count] of value.labels) {
        const next = (stat.labels.get(label) ?? 0) - count;
        if (next > 0) stat.labels.set(label, next);
        else stat.labels.delete(label);
      }
      if (stat.docIds.size === 0) phraseStats.delete(key);
    }
  };
  const add = (docId: string, analysis: DocAnalysis | undefined) => {
    if (!analysis) return;
    for (const [key, value] of analysis.phrases) {
      let stat = mutable(key);
      if (!stat) {
        stat = {
          key,
          labels: new Map(value.labels),
          docIds: new Set([docId]),
          mentions: value.mentions,
          score: value.score,
        };
        phraseStats.set(key, stat);
        cloned.add(key);
        continue;
      }
      stat.docIds.add(docId);
      stat.mentions += value.mentions;
      stat.score += value.score;
      for (const [label, count] of value.labels) {
        stat.labels.set(label, (stat.labels.get(label) ?? 0) + count);
      }
    }
  };

  for (const id of removed) remove(id, previousCache.get(id));
  for (const id of changed) remove(id, previousCache.get(id));
  for (const id of changed) add(id, analyses.get(id));
  return phraseStats;
}

function updateConcepts(
  index: KnowledgeIndex,
  docs: KnowledgeDoc[],
  analyses: Map<string, DocAnalysis>,
  previous: IncrementalIndexState,
  changed: Set<string>,
  removed: Set<string>,
): ConceptBuild {
  const phraseStats = updatePhraseStats(previous.phraseStats, changed, removed, analyses, previous.cache);
  const docTitles = new Set<string>();
  const folderNames = new Set<string>();
  for (const doc of docs) {
    docTitles.add(fold(doc.title));
    if (doc.folder) folderNames.add(fold(doc.folder.split("/").pop() ?? doc.folder));
  }

  const catalog = new Map<string, Concept>();
  const scores = new Map<string, number>();
  const n = docs.length;
  for (const stat of phraseStats.values()) {
    if (stat.docIds.size < 2 && stat.score < 6) continue;
    const label = bestLabel(stat.labels);
    if (!label || label.length < 3) continue;
    if (/^\d+$/.test(label)) continue;
    const specificity = Math.log(1 + n / (1 + stat.docIds.size));
    const score = stat.score * (0.6 + specificity) * Math.min(3, stat.mentions);
    const kind = conceptKind(stat.key, docTitles, folderNames);
    catalog.set(`phrase:${stat.key}`, {
      id: `phrase:${stat.key}`,
      label,
      kind,
      docIds: [...stat.docIds],
      mentions: stat.mentions,
    });
    scores.set(`phrase:${stat.key}`, score);
  }

  const nonPhrase = new Map<string, Concept>();
  const nonPhraseScores = new Map<string, number>();
  for (const [key, concept] of previous.conceptCatalog) {
    if (key.startsWith("phrase:")) continue;
    nonPhrase.set(key, { ...concept, docIds: [...concept.docIds] });
    nonPhraseScores.set(key, previous.conceptScores.get(key) ?? 1);
  }

  const removeContribution = (key: string, docId: string, scoreDelta = 0) => {
    const concept = nonPhrase.get(key);
    if (!concept) return;
    if (scoreDelta) nonPhraseScores.set(key, (nonPhraseScores.get(key) ?? 0) + scoreDelta);
    if (concept.docIds.includes(docId)) {
      concept.docIds = concept.docIds.filter((id) => id !== docId);
      concept.mentions -= 1;
    }
    if (concept.docIds.length === 0) {
      nonPhrase.delete(key);
      nonPhraseScores.delete(key);
    }
  };
  const addContribution = (
    key: string,
    label: string,
    kind: ConceptKind,
    docId: string,
    initialScore: number,
    scoreDelta = 0,
  ) => {
    const existing = nonPhrase.get(key);
    if (existing) {
      if (!existing.docIds.includes(docId)) {
        existing.docIds.push(docId);
        existing.mentions += 1;
      }
      if (scoreDelta) nonPhraseScores.set(key, (nonPhraseScores.get(key) ?? 0) + scoreDelta);
      return;
    }
    nonPhrase.set(key, { id: key, label, kind, docIds: [docId], mentions: 1 });
    nonPhraseScores.set(key, initialScore);
  };

  for (const id of new Set([...changed, ...removed])) {
    const oldDoc = previous.docsById.get(id);
    const oldAnalysis = previous.cache.get(id);
    if (!oldDoc) continue;
    for (const label of oldAnalysis?.techLabels ?? []) {
      removeContribution(`tech:${fold(label)}`, id, -3);
    }
    for (const tag of oldDoc.tags) removeContribution(`tag:${fold(tag)}`, id);
    if (oldDoc.folder) {
      const name = oldDoc.folder.split("/").filter(Boolean).pop() ?? oldDoc.folder;
      if (name) removeContribution(`folder:${fold(name)}`, id);
    }
  }

  for (const id of changed) {
    const doc = index.byId.get(id);
    const analysis = analyses.get(id);
    if (!doc) continue;
    for (const label of analysis?.techLabels ?? []) {
      addContribution(`tech:${fold(label)}`, label, "technology", id, 3, 3);
    }
    for (const tag of doc.tags) {
      addContribution(`tag:${fold(tag)}`, tag, "tag", id, 4);
    }
    if (doc.folder) {
      const name = doc.folder.split("/").filter(Boolean).pop() ?? doc.folder;
      if (name) addContribution(`folder:${fold(name)}`, name, "project", id, 2);
    }
  }

  for (const [key, concept] of nonPhrase) {
    catalog.set(key, concept);
    scores.set(key, nonPhraseScores.get(key) ?? 1);
  }

  const affected = finalizeConcepts(index, docs, catalog, scores, {
    concepts: previous.concepts,
    conceptsByDoc: previous.conceptsByDoc,
    scores: previous.conceptScores,
    marked: new Set([...changed, ...removed]),
  });
  return { phraseStats, catalog, scores, affected };
}

function buildIndexInternal(
  docs: KnowledgeDoc[],
  options: BuildIndexOptions,
  previousCache: Map<string, DocAnalysis> | null,
): BuildIndexResult | null {
  if (docs.length === 0) {
    const index = emptyIndex();
    return {
      index,
      cache: new Map(),
      reused: 0,
      rebuilt: 0,
      affected: 0,
      conceptsAffected: 0,
      state: {
        docIds: [],
        docsById: new Map(),
        relations: new Map(),
        concepts: new Map(),
        conceptsByDoc: new Map(),
        cache: new Map(),
        df: new Map(),
        postings: new Map(),
        norms: new Map(),
        topTerms: new Map(),
        candidates: new Map(),
        reverseCandidates: new Map(),
        phraseStats: new Map(),
        conceptCatalog: new Map(),
        conceptScores: new Map(),
      },
    };
  }

  const index = emptyIndex();
  index.docs = docs;
  const df = new Map<string, number>();
  const postings = new Map<string, string[]>();
  let totalLength = 0;

  const total = docs.length;
  const nextCache = new Map<string, DocAnalysis>();
  let reused = 0;
  let rebuilt = 0;
  docs.forEach((doc, position) => {
    if (options.isCancelled?.()) return;
    index.byId.set(doc.id, doc);

    const fingerprint = docFingerprint(doc);
    const cached = previousCache?.get(doc.id);
    let analysis: DocAnalysis;
    if (cached && cached.fingerprint === fingerprint) {
      analysis = cached;
      reused++;
    } else {
      analysis = analyzeDoc(doc);
      rebuilt++;
    }
    nextCache.set(doc.id, analysis);

    index.docTermCounts.set(doc.id, analysis.termCounts);
    index.docLengths.set(doc.id, analysis.length);
    index.embeddings.set(doc.id, analysis.embedding);
    totalLength += analysis.length;

    for (const token of analysis.termCounts.keys()) {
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

    for (const chunk of analysis.chunks) {
      index.chunks.push(chunk);
      const docChunks = index.chunksByDoc.get(doc.id);
      if (docChunks) docChunks.push(chunk);
      else index.chunksByDoc.set(doc.id, [chunk]);
    }

    if (position % 40 === 0) options.onProgress?.(position, total);
  });

  if (options.isCancelled?.()) return null;
  options.onProgress?.(total, total);

  const n = docs.length;
  for (const [token, value] of df) {
    index.idf.set(token, Math.log(1 + (n - value + 0.5) / (value + 0.5)));
  }
  index.avgDocLength = totalLength / Math.max(1, n);

  const concepts = applyConcepts(index, docs, nextCache);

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

  const candidateDocs = new Map<string, string[]>();
  for (const doc of docs) {
    const tokens = topTerms.get(doc.id) ?? [];
    const candidates = new Map<string, string[]>();
    for (const token of tokens) {
      const list = postings.get(token) ?? [];
      const limit = Math.min(list.length, MAX_POSTING);
      for (let index = 0; index < limit; index++) {
        const other = list[index];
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
    candidateDocs.set(
      doc.id,
      [...candidates.entries()]
        .filter(([, shared]) => shared.length >= 2)
        .map(([other]) => other),
    );
    relations.sort((a, b) => b.score - a.score);
    const top = relations.slice(0, MAX_RELATIONS);
    if (top.length) index.relations.set(doc.id, top);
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
  const reverseCandidates = new Map<string, Set<string>>();
  for (const [docId, ids] of candidateDocs) {
    for (const other of ids) {
      const sources = reverseCandidates.get(other) ?? new Set<string>();
      sources.add(docId);
      reverseCandidates.set(other, sources);
    }
  }
  return {
    index,
    cache: nextCache,
    reused,
    rebuilt,
    affected: docs.length,
    conceptsAffected: concepts.affected,
    state: {
      docIds: docs.map((doc) => doc.id),
      docsById: new Map(docs.map((doc) => [doc.id, { id: doc.id, title: doc.title, tags: doc.tags, folder: doc.folder }])),
      relations: index.relations,
      concepts: index.concepts,
      conceptsByDoc: index.conceptsByDoc,
      cache: nextCache,
      df,
      postings,
      norms,
      topTerms,
      candidates: candidateDocs,
      reverseCandidates,
      phraseStats: concepts.phraseStats,
      conceptCatalog: concepts.catalog,
      conceptScores: concepts.scores,
    },
  };
}

function sameStringArray(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index++) if (a[index] !== b[index]) return false;
  return true;
}

function computeHealth(index: KnowledgeIndex, docs: KnowledgeDoc[]): KnowledgeHealth {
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
  return {
    notes: notes.length,
    sources: docs.length - notes.length,
    words: docs.reduce((sum, doc) => sum + countWords(doc.text), 0),
    concepts: index.concepts.size,
    relations: uniquePairs.size,
    connected: docs.length ? connectedDocs / docs.length : 0,
    coverage: docs.length ? docsWithConcept / docs.length : 0,
    completeness,
  };
}

function buildIncrementalIndex(
  docs: KnowledgeDoc[],
  previous: IncrementalIndexState,
  options: BuildIndexOptions,
): BuildIndexResult | null {
  const index = emptyIndex();
  index.docs = docs;
  const previousIds = previous.docIds;
  const orderChanged =
    previousIds.length !== docs.length || docs.some((doc, position) => doc.id !== previousIds[position]);
  const nextCache = new Map<string, DocAnalysis>();
  const changed = new Set<string>();
  let reused = 0;
  let rebuilt = 0;
  let totalLength = 0;
  const df = new Map<string, number>();
  const postings = new Map<string, string[]>();

  for (const [position, doc] of docs.entries()) {
    if (options.isCancelled?.()) return null;
    const fingerprint = docFingerprint(doc);
    const cached = previous.cache.get(doc.id);
    let analysis: DocAnalysis;
    if (cached && cached.fingerprint === fingerprint) {
      analysis = cached;
      reused++;
    } else {
      analysis = analyzeDoc(doc);
      rebuilt++;
      changed.add(doc.id);
    }
    nextCache.set(doc.id, analysis);
    index.byId.set(doc.id, doc);
    index.docTermCounts.set(doc.id, analysis.termCounts);
    index.docLengths.set(doc.id, analysis.length);
    index.embeddings.set(doc.id, analysis.embedding);
    totalLength += analysis.length;

    for (const token of analysis.termCounts.keys()) {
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
    for (const chunk of analysis.chunks) {
      index.chunks.push(chunk);
      const docChunks = index.chunksByDoc.get(doc.id);
      if (docChunks) docChunks.push(chunk);
      else index.chunksByDoc.set(doc.id, [chunk]);
    }
    if (position % 40 === 0) options.onProgress?.(position, docs.length);
  }

  if (options.isCancelled?.()) return null;
  const n = docs.length;
  for (const [token, value] of df) {
    index.idf.set(token, Math.log(1 + (n - value + 0.5) / (value + 0.5)));
  }
  index.avgDocLength = totalLength / Math.max(1, n);

  const removed = new Set([...previous.cache.keys()].filter((id) => !nextCache.has(id)));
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

  const affected = new Set<string>();
  if (n !== previousIds.length || orderChanged) {
    for (const doc of docs) affected.add(doc.id);
  } else {
    for (const id of changed) affected.add(id);
    for (const id of removed) {
      for (const source of previous.reverseCandidates.get(id) ?? []) affected.add(source);
    }
    const touchedTokens = new Set<string>();
    for (const id of removed) {
      for (const token of previous.cache.get(id)?.termCounts.keys() ?? []) touchedTokens.add(token);
    }
    for (const id of changed) {
      for (const token of previous.cache.get(id)?.termCounts.keys() ?? []) touchedTokens.add(token);
      for (const token of nextCache.get(id)?.termCounts.keys() ?? []) touchedTokens.add(token);
    }
    const changedTokens = new Set<string>();
    for (const token of touchedTokens) {
      const oldDf = previous.df.get(token) ?? 0;
      const newDf = df.get(token) ?? 0;
      if (oldDf === newDf && sameStringArray(previous.postings.get(token) ?? [], postings.get(token) ?? [])) {
        continue;
      }
      changedTokens.add(token);
    }
    if (changedTokens.size > 0) {
      for (const doc of docs) {
        const counts = index.docTermCounts.get(doc.id);
        if (!counts) continue;
        for (const token of counts.keys()) {
          if (changedTokens.has(token)) {
            affected.add(doc.id);
            break;
          }
        }
      }
    }
    for (const id of changed) {
      for (const source of previous.reverseCandidates.get(id) ?? []) affected.add(source);
    }
  }

  const queue = [...affected];
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const id = queue[cursor];
    if (!nextCache.has(id)) continue;
    const oldNorm = previous.norms.get(id);
    if (oldNorm === undefined || oldNorm !== norms.get(id) || changed.has(id)) {
      for (const source of previous.reverseCandidates.get(id) ?? []) {
        if (!affected.has(source)) {
          affected.add(source);
          queue.push(source);
        }
      }
    }
  }
  for (const id of removed) affected.delete(id);

  const topTerms = new Map(previous.topTerms);
  for (const id of affected) {
    const counts = index.docTermCounts.get(id);
    if (!counts) {
      topTerms.delete(id);
      continue;
    }
    const ranked = [...counts.entries()]
      .map(([token, value]) => ({
        token,
        weight: value * (index.idf.get(token) ?? 0),
        df: df.get(token) ?? 0,
      }))
      .filter((entry) => entry.df >= 2 && entry.df <= Math.max(20, n * 0.6))
      .sort((a, b) => b.weight - a.weight)
      .slice(0, 12);
    topTerms.set(id, ranked.map((entry) => entry.token));
  }
  for (const id of removed) topTerms.delete(id);

  const candidates = new Map(previous.candidates);
  for (const id of [...removed, ...affected]) candidates.delete(id);
  for (const id of affected) {
    const tokens = topTerms.get(id) ?? [];
    const found = new Map<string, string[]>();
    for (const token of tokens) {
      const list = postings.get(token) ?? [];
      const limit = Math.min(list.length, MAX_POSTING);
      for (let index = 0; index < limit; index++) {
        const other = list[index];
        if (other === id) continue;
        const shared = found.get(other) ?? [];
        shared.push(token);
        found.set(other, shared);
      }
    }
    candidates.set(
      id,
      [...found.entries()].filter(([, shared]) => shared.length >= 2).map(([other]) => other),
    );
  }
  for (const [id, ids] of candidates) {
    if (!nextCache.has(id)) {
      candidates.delete(id);
      continue;
    }
    const filtered = ids.filter((other) => nextCache.has(other));
    if (filtered.length !== ids.length) candidates.set(id, filtered);
  }

  const relations = new Map<string, Relation[]>();
  for (const doc of docs) {
    const id = doc.id;
    if (!affected.has(id)) {
      const old = previous.relations.get(id);
      if (old) {
        const kept = old.filter((relation) => nextCache.has(relation.targetId));
        if (kept.length) relations.set(id, kept);
      }
      continue;
    }
    const tokens = topTerms.get(id) ?? [];
    const found = new Map<string, string[]>();
    for (const token of tokens) {
      const list = postings.get(token) ?? [];
      const limit = Math.min(list.length, MAX_POSTING);
      for (let index = 0; index < limit; index++) {
        const other = list[index];
        if (other === id) continue;
        const shared = found.get(other) ?? [];
        shared.push(token);
        found.set(other, shared);
      }
    }
    const countsA = index.docTermCounts.get(id) ?? new Map();
    const normA = norms.get(id) ?? 1;
    const scored: Relation[] = [];
    for (const [other, shared] of found) {
      if (shared.length < 2) continue;
      const countsB = index.docTermCounts.get(other) ?? new Map();
      let dot = 0;
      for (const token of shared) {
        const idf = index.idf.get(token) ?? 0;
        dot += (countsA.get(token) ?? 0) * idf * (countsB.get(token) ?? 0) * idf;
      }
      const score = dot / (normA * (norms.get(other) ?? 1));
      if (score < MIN_RELATION_SCORE) continue;
      scored.push({ sourceId: id, targetId: other, score, shared: shared.slice(0, 5) });
    }
    scored.sort((a, b) => b.score - a.score);
    const top = scored.slice(0, MAX_RELATIONS);
    if (top.length) relations.set(id, top);
  }
  index.relations = relations;

  const concepts = updateConcepts(index, docs, nextCache, previous, changed, removed);
  index.health = computeHealth(index, docs);
  index.builtAt = Date.now();

  const reverseCandidates = new Map<string, Set<string>>();
  for (const [docId, ids] of candidates) {
    for (const other of ids) {
      const sources = reverseCandidates.get(other) ?? new Set<string>();
      sources.add(docId);
      reverseCandidates.set(other, sources);
    }
  }

  return {
    index,
    cache: nextCache,
    reused,
    rebuilt,
    affected: affected.size,
    conceptsAffected: concepts.affected,
    state: {
      docIds: docs.map((doc) => doc.id),
      docsById: new Map(docs.map((doc) => [doc.id, { id: doc.id, title: doc.title, tags: doc.tags, folder: doc.folder }])),
      relations: index.relations,
      concepts: index.concepts,
      conceptsByDoc: index.conceptsByDoc,
      cache: nextCache,
      df,
      postings,
      norms,
      topTerms,
      candidates,
      reverseCandidates,
      phraseStats: concepts.phraseStats,
      conceptCatalog: concepts.catalog,
      conceptScores: concepts.scores,
    },
  };
}

/**
 * Attaches the optional Gemini vectors to a built index. The model id is stored
 * with them so a query from another space never mixes ranks with this one.
 */
export function withRemoteEmbeddings(
  index: KnowledgeIndex,
  modelId: string,
  vectors: Map<string, Float32Array>,
): KnowledgeIndex {
  const remoteEmbeddings = new Map<string, Float32Array>();
  for (const doc of index.docs) {
    const vector = vectors.get(doc.id);
    if (vector && vector.length > 0) remoteEmbeddings.set(doc.id, vector);
  }
  return { ...index, remoteEmbeddings, remoteEmbeddingModel: remoteEmbeddings.size ? modelId : "" };
}

export function buildIndex(docs: KnowledgeDoc[], options: BuildIndexOptions = {}): KnowledgeIndex | null {
  return buildIndexInternal(docs, options, null)?.index ?? null;
}

/** Reuses per-document extraction and only recomputes relations for affected notes. */
export function buildIndexIncremental(
  docs: KnowledgeDoc[],
  previous: IncrementalIndexState | null,
  options: BuildIndexOptions = {},
): BuildIndexResult | null {
  if (!previous || previous.docIds.length === 0) return buildIndexInternal(docs, options, previous?.cache ?? null);
  return buildIncrementalIndex(docs, previous, options);
}
