/**
 * Deterministic folder map for folder-scoped questions.
 *
 * The assistant needs structure (which subfolders exist, how many notes each
 * holds) that retrieval cannot provide: search only sees indexed text, so empty
 * subfolders and note titles filed under them are invisible to it. This module
 * builds that map locally from the notes and folders already in memory, without
 * an extra provider or IPC call.
 */

import type { Folder } from "../types/models";
import { truncate } from "./text";

export interface FolderMapNote {
  title: string;
  folderId: number | null;
}

export interface FolderMapInput {
  /** Selected folder path, e.g. "projects" or "projects/recipes". */
  path: string;
  folders: Folder[];
  /** Only notes the user allows the assistant to see. */
  notes: FolderMapNote[];
}

export const FOLDER_MAP_MAX_CHARS = 2400;
const MAX_TITLES_PER_FOLDER = 8;

/** id → "parent/child" path, with a guard for broken parent links. */
export function folderPathMap(folders: Folder[]): Map<number, string> {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const memo = new Map<number, string>();
  const resolve = (id: number, seen: Set<number>): string => {
    const cached = memo.get(id);
    if (cached !== undefined) return cached;
    const folder = byId.get(id);
    if (!folder || seen.has(id)) return "";
    seen.add(id);
    const parent = folder.parentId != null ? resolve(folder.parentId, seen) : "";
    const path = parent ? `${parent}/${folder.name}` : folder.name;
    memo.set(id, path);
    return path;
  };
  folders.forEach((folder) => resolve(folder.id, new Set()));
  return memo;
}

function inside(path: string, root: string): boolean {
  return path === root || path.startsWith(`${root}/`);
}

/**
 * Markdown lines listing every folder in the subtree (empty ones included),
 * each with its note count and note titles. Returns "" when the path matches
 * no known folder, so the caller can omit the section entirely.
 */
export function buildFolderMap({ path, folders, notes }: FolderMapInput): string {
  const root = path.trim().replace(/\/+$/, "");
  if (!root) return "";

  const paths = folderPathMap(folders);
  const scoped = [...paths.values()].filter((candidate) => inside(candidate, root));
  if (scoped.length === 0) return "";

  const titlesByPath = new Map<string, string[]>();
  for (const note of notes) {
    if (note.folderId == null) continue;
    const folderPath = paths.get(note.folderId);
    if (!folderPath || !inside(folderPath, root)) continue;
    const list = titlesByPath.get(folderPath) ?? [];
    list.push(truncate(note.title.trim() || "Untitled", 80));
    titlesByPath.set(folderPath, list);
  }

  scoped.sort((left, right) => left.localeCompare(right));
  const subtreeCount = (folderPath: string) =>
    scoped.reduce((total, candidate) => {
      if (!inside(candidate, folderPath)) return total;
      return total + (titlesByPath.get(candidate)?.length ?? 0);
    }, 0);

  const emptyFolders = scoped.filter((folderPath) => subtreeCount(folderPath) === 0).length;
  const totalNotes = scoped.reduce((total, folderPath) => total + (titlesByPath.get(folderPath)?.length ?? 0), 0);
  const header = `${scoped.length} folders · ${totalNotes} notes · ${emptyFolders} empty · root: ${root}`;

  const lines: string[] = [];
  let used = header.length + 1;
  let truncated = false;
  const push = (line: string): boolean => {
    if (used + line.length + 1 > FOLDER_MAP_MAX_CHARS) {
      truncated = true;
      return false;
    }
    lines.push(line);
    used += line.length + 1;
    return true;
  };

  for (const folderPath of scoped) {
    const depth = folderPath.split("/").length - root.split("/").length;
    const indent = "  ".repeat(Math.max(0, depth));
    const titles = [...(titlesByPath.get(folderPath) ?? [])].sort((a, b) => a.localeCompare(b));
    const direct = titles.length;
    const subtree = subtreeCount(folderPath);
    // Direct titles are listed, so the line counts direct notes; the subtree
    // total is added only when it differs, to avoid a count that looks wrong.
    const suffix =
      subtree === 0
        ? " — 0 notes (empty)"
        : ` — ${direct} note${direct === 1 ? "" : "s"}` +
          (subtree !== direct ? ` (${subtree} in subtree)` : "");
    if (!push(`${indent}${folderPath}${suffix}`)) break;
    let full = false;
    for (const title of titles.slice(0, MAX_TITLES_PER_FOLDER)) {
      if (!push(`${indent}  - ${title}`)) {
        full = true;
        break;
      }
    }
    if (full) break;
    if (direct > MAX_TITLES_PER_FOLDER) {
      if (!push(`${indent}  +${direct - MAX_TITLES_PER_FOLDER} more note(s)`)) break;
    }
  }

  if (lines.length === 0) return "";
  const body = lines.join("\n");
  return truncated ? `${header}\n${body}\n… (map truncated)` : `${header}\n${body}`;
}
