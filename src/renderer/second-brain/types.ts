/**
 * Domain model for the Brain Graph IA workspace.
 *
 * Everything here is renderer-local and account-scoped: notes stay the source of
 * truth for note content, while this store keeps derived knowledge, imported
 * sources, suggestions, research briefs, agent runs and an audit trail.
 */

export type DocumentKind = "note" | "source";

export interface KnowledgeDoc {
  id: string;
  kind: DocumentKind;
  title: string;
  text: string;
  noteId?: number;
  sourceId?: string;
  /** Original source kind (conversation, document, web) for provenance text. */
  sourceKind?: SourceKind;
  /** Provenance of an imported source (file name, provider or URL). */
  origin?: string;
  folder?: string;
  tags: string[];
  createdAt?: number;
  updatedAt: number;
  wordCount: number;
  excluded?: boolean;
}

export type ConceptKind = "technology" | "concept" | "entity" | "tag" | "project";

export interface Concept {
  id: string;
  label: string;
  kind: ConceptKind;
  docIds: string[];
  mentions: number;
}

export interface DocChunk {
  id: string;
  docId: string;
  index: number;
  heading: string;
  text: string;
  tokens: string[];
  termCounts: Map<string, number>;
}

export interface Relation {
  sourceId: string;
  targetId: string;
  score: number;
  shared: string[];
}

export interface KnowledgeHealth {
  notes: number;
  sources: number;
  words: number;
  concepts: number;
  relations: number;
  /** Share of notes with at least one link or shared concept. */
  connected: number;
  /** Share of notes that mention at least one repeatedly-used concept. */
  coverage: number;
  /** Average completeness score of note bodies, 0..1. */
  completeness: number;
}

export interface KnowledgeIndex {
  docs: KnowledgeDoc[];
  byId: Map<string, KnowledgeDoc>;
  chunks: DocChunk[];
  /** docId -> chunks, avoids scanning every passage for each hit. */
  chunksByDoc: Map<string, DocChunk[]>;
  /** docId -> concept ids */
  conceptsByDoc: Map<string, string[]>;
  concepts: Map<string, Concept>;
  /** docId -> related docs, strongest first. */
  relations: Map<string, Relation[]>;
  /** concept id -> doc ids */
  docsByConcept: Map<string, string[]>;
  idf: Map<string, number>;
  docTermCounts: Map<string, Map<string, number>>;
  docLengths: Map<string, number>;
  /** docId -> local hashed embedding, used to rank beyond exact terms. */
  embeddings: Map<string, Float32Array>;
  embeddingModel: string;
  /** docId -> optional Gemini vector; empty unless that provider is enabled. */
  remoteEmbeddings: Map<string, Float32Array>;
  /** Identifier of the remote vector space (model@dimensions), "" when unused. */
  remoteEmbeddingModel: string;
  avgDocLength: number;
  health: KnowledgeHealth;
  builtAt: number;
  tagIndex: Map<string, string[]>;
}

export type SourceKind = "conversation" | "document" | "web" | "note";

export interface BrainSource {
  id: string;
  kind: SourceKind;
  title: string;
  /** Where it came from: provider + conversation id, file name, URL or "note". */
  origin: string;
  provider?: string;
  content: string;
  capturedAt: number;
  hash: string;
  redactions: number;
  /** Markdown/TXT text only; binary formats are pasted or converted by the user. */
  fileType?: string;
  noteId?: number;
  processedAt?: number;
}

export type AgentId =
  | "importer"
  | "organizer"
  | "researcher"
  | "reviewer"
  | "writer"
  | "connector"
  | "summarizer"
  | "updater"
  | "programmer"
  | "planner";

export type SuggestionKind =
  | "link"
  | "tag"
  | "folder"
  | "cluster"
  | "gap"
  | "duplicate"
  | "contradiction"
  | "stale"
  | "synthesis"
  | "summary"
  | "code";

export type SuggestionStatus = "open" | "accepted" | "dismissed";

export interface Suggestion {
  id: string;
  kind: SuggestionKind;
  agent: AgentId;
  docId: string;
  relatedDocId?: string;
  title: string;
  detail: string;
  /** Quotes or note titles that justify the suggestion. */
  evidence: string[];
  confidence: number;
  status: SuggestionStatus;
  createdAt: number;
  /** Suggested tags, questions, link target or draft body. */
  payload?: {
    tags?: string[];
    questions?: string[];
    linkTo?: string;
    draftTitle?: string;
    draftBody?: string;
    conceptId?: string;
    /** Subfolder under the AI Brain root where an accepted note is created. */
    folder?: string;
    /** Notes a concept-folder suggestion would move together. */
    docIds?: string[];
  };
}

export interface NoteVersion {
  id: string;
  noteId: number;
  noteTitle: string;
  content: string;
  at: number;
  reason: string;
}

export type ResearchPriority = "low" | "normal" | "high";
export type ResearchStatus = "queued" | "running" | "dispatched" | "completed" | "failed" | "canceled";
export type ResearchProposalMode = "append" | "replace";

export interface ResearchProposal {
  noteId: number;
  noteTitle: string;
  mode: ResearchProposalMode;
  /** Note body when the proposal was prepared, used for the diff and conflict check. */
  before: string;
  /** Candidate body that will be written if the user applies it. */
  after: string;
  /** Hash of `before`; applying is refused if the note changed in the meantime. */
  baseHash: string;
  createdAt: number;
  appliedAt?: number;
}

export interface ResearchTask {
  id: string;
  objective: string;
  questions: string[];
  context: string;
  originDocId?: string;
  originTitle?: string;
  priority: ResearchPriority;
  status: ResearchStatus;
  createdAt: number;
  updatedAt: number;
  brief: string;
  result?: string;
  proposal?: ResearchProposal;
  provider?: AiProviderId;
  model?: string;
  error?: string;
  startedAt?: number;
  finishedAt?: number;
}

export interface AgentRun {
  id: string;
  agent: AgentId;
  startedAt: number;
  finishedAt: number;
  status: "ok" | "error";
  summary: string;
  produced: number;
  error?: string;
}

export type ActivityKind =
  | "index"
  | "agent"
  | "suggestion"
  | "research"
  | "import"
  | "settings"
  | "chat"
  | "edit";

export interface ActivityEvent {
  id: string;
  at: number;
  kind: ActivityKind;
  message: string;
  meta?: string;
}

export interface Citation {
  docId: string;
  title: string;
  excerpt: string;
  score: number;
  noteId?: number;
  /** Provenance of an imported source, so a citation can be traced back. */
  origin?: string;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  at: number;
  citations?: Citation[];
  provider?: "local" | AiProviderId;
  model?: string;
  fallbackFrom?: AiProviderId;
  fallbackReason?: string;
  usage?: { inputTokens?: number; outputTokens?: number };
  pending?: boolean;
  error?: string;
}

export interface Automation {
  id: "dedupe" | "gaps" | "stale" | "relations" | "organize" | "planner";
  name: string;
  description: string;
  enabled: boolean;
  lastRunAt?: number;
}

export type AiProviderId = "gemini" | "openrouter" | "ollama";
export type AiMode = "auto" | "manual";

export interface AiManualModel {
  provider: AiProviderId;
  model: string;
}

export interface AiEmbeddingSettings {
  /** Off by default: text leaves the machine only when this is on. */
  enabled: boolean;
  model: string;
  dimensions: number;
}

export interface EmbeddingStatus {
  state: "idle" | "running" | "ready" | "error" | "disabled";
  model?: string;
  done?: number;
  total?: number;
  /** Vectors answered from the main-process hash cache. */
  cached?: number;
  error?: string;
}

export interface AiSettings {
  mode: AiMode;
  /** Kept for old saved settings; manual mode now uses manualModels. */
  manualProvider: AiProviderId;
  manualModels: AiManualModel[];
  fallback: boolean;
  /** Explicit consent to send the selected passages to Gemini or OpenRouter. */
  allowCloud: boolean;
  dailyRequestLimit: number;
  gemini: { enabled: boolean; model: string };
  openrouter: { enabled: boolean; models: string[] };
  ollama: { enabled: boolean; url: string; model: string };
  embeddings: AiEmbeddingSettings;
}

export interface AiBrainSettings {
  /** When on, every note the AI creates lands under `rootFolder`. */
  enabled: boolean;
  rootFolder: string;
  /** Kept for older stores; the idea pass now reads every note outside AI Brain. */
  reviewFolder: string;
  maxIdeas: number;
}

export interface AutomationPolicy {
  /** Accepts tag, folder and research-brief suggestions without a click. */
  autoTriage: boolean;
  /** Runs queued research briefs automatically, one at a time. */
  autoResearch: boolean;
  lastResearchAt?: number;
  /** Asks the model for ideas and creates those notes without a click. */
  autoIdeas: boolean;
  lastIdeasAt?: number;
  /** Doc id where the last pass stopped, so the next pass continues the sweep. */
  lastIdeasDocId?: string;
  /** Last model-written plan, throttled by the same automation cooldown. */
  lastPlanAt?: number;
  lastPlanDocId?: string;
}

export interface BrainSettings {
  excludeNoteIds: number[];
  redactSecrets: boolean;
  ai: AiSettings;
  aiBrain: AiBrainSettings;
  automation: AutomationPolicy;
}

export interface BrainStore {
  version: 1;
  sources: BrainSource[];
  suggestions: Suggestion[];
  versions: NoteVersion[];
  research: ResearchTask[];
  runs: AgentRun[];
  activity: ActivityEvent[];
  chat: ChatMessage[];
  automations: Automation[];
  reviewed: Record<string, number>;
  settings: BrainSettings;
}

export interface IndexProgress {
  done: number;
  total: number;
  label: string;
}
