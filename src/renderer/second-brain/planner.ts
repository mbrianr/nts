/**
 * Planner pass.
 *
 * One read-only pass over everything the user keeps outside AI Brain. It reuses
 * the deterministic detectors for tags, folders, links, gaps, duplicates,
 * stale notes and concept folders. The plan text itself is written by the model
 * and saved inside AI Brain/Plans.
 */

import {
  detectDuplicates,
  detectGaps,
  detectStale,
  suggestConceptFolders,
  suggestFolders,
  suggestLinks,
  suggestTags,
  synthesizeConcepts,
} from "./detectors";
import { isFolderInside } from "./text";
import type { KnowledgeDoc, KnowledgeIndex, Suggestion } from "./types";

function userNotesOf(index: KnowledgeIndex, root: string): KnowledgeDoc[] {
  return index.docs.filter(
    (doc) => doc.kind === "note" && !isFolderInside(doc.folder, root),
  );
}

/**
 * Reads every note outside AI Brain and returns the action suggestions for
 * those notes. Nothing outside AI Brain is written: accepted items land in an
 * AI Brain concept folder or stay in the user's review queue.
 */
export function planVault(index: KnowledgeIndex, rootFolder = "AI Brain"): Suggestion[] {
  const root = rootFolder.trim() || "AI Brain";
  const notes = userNotesOf(index, root);
  if (notes.length === 0) return [];
  const userIds = new Set(notes.map((doc) => doc.id));

  return [
    ...suggestTags(index),
    ...suggestFolders(index),
    ...suggestLinks(index),
    ...detectGaps(index),
    ...detectDuplicates(index),
    ...detectStale(index),
    ...suggestConceptFolders(index, root),
    ...synthesizeConcepts(index),
  ].filter((item) => userIds.has(item.docId));
}

/** The notes a planner pass would read, exported for tests. */
export function plannerScope(index: KnowledgeIndex, rootFolder = "AI Brain"): string[] {
  const root = rootFolder.trim() || "AI Brain";
  return userNotesOf(index, root).map((doc) => doc.id);
}
