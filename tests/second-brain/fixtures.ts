import type { KnowledgeDoc } from "../../src/renderer/second-brain/types";

export interface Topic {
  title: string;
  tag: string;
  body: string;
}

export const TOPICS: Topic[] = [
  {
    title: "Local-first storage",
    tag: "local-first",
    body:
      "Local-first storage keeps notes on this device. Encryption protects the local database, snapshots make edits reversible, and sync stays optional. The renderer never needs a network to read a note.",
  },
  {
    title: "BM25 retrieval",
    tag: "retrieval",
    body:
      "BM25 ranks chunks by term frequency and inverse document frequency. Citations point at passages, not whole documents. Queries stay lexical until an embedding model is measured and enabled.",
  },
  {
    title: "Research proposals",
    tag: "research",
    body:
      "A research proposal compares a pasted result with the origin note. Review shows additions and removals. Applying requires approval, a content hash check and a snapshot of the previous body.",
  },
  {
    title: "TypeScript React Electron",
    tag: "typescript",
    body:
      "The renderer is built with TypeScript and React. Electron exposes a narrow preload API. Components stay local and the main process owns filesystem access and persistence.",
  },
  {
    title: "Ollama loopback",
    tag: "ollama",
    body:
      "Ollama runs on loopback at 127.0.0.1. Local models can answer from retrieved passages, but the app must work offline when Ollama is absent. Embeddings remain optional.",
  },
  {
    title: "Knowledge graph",
    tag: "graph",
    body:
      "Concepts and relations form a local knowledge graph. Tags, folders and recurring phrases connect notes. Suggestions are proposals until a human accepts them.",
  },
  {
    title: "Offline sync queue",
    tag: "offline",
    body:
      "Offline sync queues note changes and replays them when the API returns. Conflicts are detected with hashes. The local cache remains the source of truth while disconnected.",
  },
  {
    title: "Playwright acceptance",
    tag: "testing",
    body:
      "Playwright drives the packaged Electron app for acceptance tests. Unit tests run with node:test and esbuild. A synthetic corpus measures indexing and search without claiming production speed.",
  },
];

export function makeDoc(index: number, overrides: Partial<KnowledgeDoc> = {}): KnowledgeDoc {
  const topic = TOPICS[index % TOPICS.length];
  const title = overrides.title ?? `${topic.title} ${index + 1}`;
  const text =
    overrides.text ??
    [
      `# ${title}`,
      "",
      topic.body,
      "",
      "## Notes",
      "",
      `This note records ${topic.title.toLowerCase()} decisions for the local knowledge base. It keeps snapshots, citations and reviewable changes in one place.`,
    ].join("\n");
  const now = Date.UTC(2025, 0, 1) + index * 1_000;
  return {
    id: `note:${index + 1}`,
    kind: "note",
    title,
    text,
    noteId: index + 1,
    folder: index % 3 === 0 ? "Research" : "Notes",
    tags: [topic.tag],
    createdAt: now,
    updatedAt: now,
    wordCount: text.split(/\s+/).filter(Boolean).length,
    ...overrides,
  };
}

export function buildCorpus(count: number): KnowledgeDoc[] {
  return Array.from({ length: count }, (_, index) => makeDoc(index));
}

export function makeSource(overrides: Partial<KnowledgeDoc> = {}): KnowledgeDoc {
  return {
    ...makeDoc(0, {
      id: "source:1",
      kind: "source",
      title: "Imported architecture conversation",
      noteId: undefined,
      sourceId: "source-1",
      sourceKind: "conversation",
      origin: "Imported conversation",
      folder: undefined,
      tags: [],
      text: [
        "# Imported architecture conversation",
        "",
        "We decided to keep the knowledge store local-first and encrypted. The offline sync queue should replay note changes after the API returns.",
        "",
        "Open question: should embeddings be enabled before measuring lexical recall?",
        "",
        "The next step is to add snapshot tests and a reversible research diff.",
        "",
        "The knowledge index stays local. A review queue keeps every proposal visible until a human approves it.",
      ].join("\n"),
    }),
    ...overrides,
  };
}
