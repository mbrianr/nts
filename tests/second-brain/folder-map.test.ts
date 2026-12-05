import assert from "node:assert/strict";
import test from "node:test";

import { buildFolderMap } from "../../src/renderer/second-brain/folderMap";
import type { Folder } from "../../src/renderer/types/models";

function makeFolder(id: number, name: string, parentId: number | null = null): Folder {
  return { id, name, parentId };
}

const FOLDERS: Folder[] = [
  makeFolder(1, "projects"),
  makeFolder(2, "recipes", 1),
  makeFolder(3, "archive", 1),
  makeFolder(4, "metrics"),
  makeFolder(5, "projects-notes"),
  makeFolder(6, "nested", 4),
];

test("folder map lists the subtree, empty folders and note titles", () => {
  const map = buildFolderMap({
    path: "projects",
    folders: FOLDERS,
    notes: [
      { title: "Parser notes", folderId: 2 },
      { title: "Roadmap", folderId: 1 },
      { title: "Outside", folderId: 4 },
    ],
  });

  assert.match(map, /3 folders · 2 notes · 1 empty · root: projects/);
  assert.match(map, /^projects — 1 note \(2 in subtree\)$/m);
  assert.match(map, /^ {2}projects\/recipes — 1 note$/m);
  assert.match(map, /^ {2}projects\/archive — 0 notes \(empty\)$/m);
  assert.match(map, /^ {2} {2}- Parser notes$/m);
  // A sibling folder whose name starts with the root must not leak in.
  assert.doesNotMatch(map, /metrics|projects-notes/);
});

test("folder map accepts a nested root and keeps ordering deterministic", () => {
  const map = buildFolderMap({
    path: "projects/",
    folders: FOLDERS,
    notes: [
      { title: "Zeta", folderId: 2 },
      { title: "Alfa", folderId: 2 },
    ],
  });
  assert.equal(map.split("\n")[0], "3 folders · 2 notes · 1 empty · root: projects");
  const titles = map.split("\n").filter((line) => line.trim().startsWith("- "));
  assert.deepEqual(titles.map((line) => line.trim()), ["- Alfa", "- Zeta"]);
});

test("folder map returns nothing when the path is unknown or empty", () => {
  assert.equal(buildFolderMap({ path: "", folders: FOLDERS, notes: [] }), "");
  assert.equal(buildFolderMap({ path: "missing", folders: FOLDERS, notes: [] }), "");
});

test("folder map caps titles per folder", () => {
  const notes = Array.from({ length: 20 }, (_, index) => ({
    title: `Note ${String(index).padStart(2, "0")}`,
    folderId: 1,
  }));
  const map = buildFolderMap({ path: "projects", folders: FOLDERS, notes });

  assert.match(map, /\+12 more note\(s\)/);
  assert.equal(map.split("\n").filter((line) => line.trim().startsWith("- ")).length, 8);
});

test("folder map stops at its character budget for very large trees", () => {
  const folders = [makeFolder(1, "projects")];
  const notes: Array<{ title: string; folderId: number | null }> = [];
  for (let index = 0; index < 60; index += 1) {
    const id = 100 + index;
    folders.push(makeFolder(id, `subfolder-with-a-long-name-${index}`, 1));
    notes.push({ title: `Deeply filed note number ${index}`, folderId: id });
  }
  const map = buildFolderMap({ path: "projects", folders, notes });

  assert.ok(map.length <= 2400 + 40, `map too long: ${map.length}`);
  assert.match(map, /map truncated/);
});
