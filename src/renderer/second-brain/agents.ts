/** Agent profiles: each is a deterministic specialist pass over the index. */

import {
  analyzeSources,
  detectContradictions,
  detectDuplicates,
  detectGaps,
  detectStale,
  distillSources,
  findCodeIssues,
  suggestConceptFolders,
  suggestFolders,
  suggestLinks,
  suggestSummaries,
  suggestTags,
  synthesizeConcepts,
} from "./detectors";
import { planVault } from "./planner";
import type { AgentId, KnowledgeIndex, Suggestion } from "./types";

export interface AgentDefinition {
  id: AgentId;
  name: string;
  role: string;
  description: string;
  detect: (index: KnowledgeIndex) => Suggestion[];
}

export const AGENTS: AgentDefinition[] = [
  {
    id: "planner",
    name: "Planner",
    role: "Whole vault",
    description:
      "Reads every note outside AI Brain, runs the structure, link, gap and freshness checks in one pass and drafts a plan note inside AI Brain/Plans.",
    detect: (index) => planVault(index),
  },
  {
    id: "importer",
    name: "Importer",
    role: "Sources → notes",
    description: "Drafts a knowledge note from each imported source and connects it to related notes.",
    detect: (index) => [...distillSources(index), ...analyzeSources(index)],
  },
  {
    id: "organizer",
    name: "Organizer",
    role: "Tags & structure",
    description: "Suggests tags and a folder for notes that never got filed, using recurring concepts and related notes.",
    detect: (index) => [...suggestTags(index), ...suggestFolders(index), ...suggestConceptFolders(index)],
  },
  {
    id: "connector",
    name: "Connector",
    role: "Relations",
    description: "Finds notes that discuss the same idea without linking to each other.",
    detect: suggestLinks,
  },
  {
    id: "reviewer",
    name: "Reviewer",
    role: "Quality control",
    description: "Verifies near-duplicates and looks for claims that contradict each other.",
    detect: (index) => [...detectDuplicates(index), ...detectContradictions(index)],
  },
  {
    id: "researcher",
    name: "Researcher",
    role: "Gaps",
    description: "Finds dangling links, stubs and unresolved questions worth a research brief.",
    detect: detectGaps,
  },
  {
    id: "writer",
    name: "Writer",
    role: "Drafts",
    description: "Drafts extractive summaries of long notes, without inventing content.",
    detect: suggestSummaries,
  },
  {
    id: "summarizer",
    name: "Summarizer",
    role: "Synthesis",
    description: "Clusters notes around a shared concept and drafts a synthesis page.",
    detect: synthesizeConcepts,
  },
  {
    id: "updater",
    name: "Updater",
    role: "Freshness",
    description: "Flags notes that cite old years or versions and may no longer hold.",
    detect: detectStale,
  },
  {
    id: "programmer",
    name: "Programmer",
    role: "Code & commands",
    description: "Reviews unexplained code blocks and destructive shell commands.",
    detect: findCodeIssues,
  },
];

export function agentById(id: AgentId): AgentDefinition {
  return AGENTS.find((agent) => agent.id === id) ?? AGENTS[0];
}

/** Stable identity for a suggestion, used to keep review decisions across re-runs. */
export function suggestionFingerprint(suggestion: Suggestion): string {
  return [
    suggestion.kind,
    suggestion.docId,
    suggestion.relatedDocId ?? "",
    suggestion.payload?.linkTo ?? "",
    suggestion.payload?.folder ?? "",
    suggestion.payload?.draftTitle ?? "",
    (suggestion.payload?.tags ?? []).join(","),
    suggestion.title,
  ].join("|");
}
