/**
 * Deterministic detectors behind the agents. They only read the index and
 * produce reviewable suggestions; no note is modified here.
 */

import { uid } from "./ids";
import type {
  AgentId,
  Concept,
  KnowledgeDoc,
  KnowledgeIndex,
  Suggestion,
  SuggestionKind,
} from "./types";
import {
  extractCodeBlocks,
  extractWikiLinks,
  fold,
  isFolderInside,
  jaccard,
  markdownToPlain,
  openQuestions,
  shingleSet,
  splitSentences,
  tokenize,
  truncate,
} from "./text";

const CURRENT_YEAR = new Date().getFullYear();

function suggestion(input: {
  kind: SuggestionKind;
  agent: AgentId;
  docId: string;
  relatedDocId?: string;
  title: string;
  detail: string;
  evidence?: string[];
  confidence: number;
  payload?: Suggestion["payload"];
}): Suggestion {
  return {
    id: uid("sug"),
    createdAt: Date.now(),
    status: "open",
    evidence: [],
    ...input,
  };
}

export function notesOf(index: KnowledgeIndex): KnowledgeDoc[] {
  return index.docs.filter((doc) => doc.kind === "note");
}

function noteTitleMap(index: KnowledgeIndex): Map<string, KnowledgeDoc> {
  const map = new Map<string, KnowledgeDoc>();
  for (const doc of index.docs) {
    if (doc.kind !== "note") continue;
    const key = fold(doc.title.trim());
    if (key && !map.has(key)) map.set(key, doc);
  }
  return map;
}

function existingLinkKeys(index: KnowledgeIndex, doc: KnowledgeDoc): Set<string> {
  const byTitle = noteTitleMap(index);
  const keys = new Set<string>();
  for (const target of extractWikiLinks(doc.text)) {
    const found = byTitle.get(fold(target)) ?? byTitle.get(fold(target.split("/").pop() ?? target));
    if (found) keys.add(found.id);
  }
  return keys;
}

function firstSentence(doc: KnowledgeDoc): string {
  const sentences = splitSentences(markdownToPlain(doc.text));
  return truncate(sentences[0] ?? markdownToPlain(doc.text), 160);
}

function pairKey(a: string, b: string): string {
  return [a, b].sort().join("|");
}

/* ------------------------------------------------------------------------- */
/* Reviewer: duplicates + contradictions                                      */
/* ------------------------------------------------------------------------- */

export function detectDuplicates(index: KnowledgeIndex): Suggestion[] {
  const results: Suggestion[] = [];
  const seen = new Set<string>();
  const shingles = new Map<string, Set<string>>();
  const shingleOf = (doc: KnowledgeDoc) => {
    const cached = shingles.get(doc.id);
    if (cached) return cached;
    const value = shingleSet(doc.text);
    shingles.set(doc.id, value);
    return value;
  };

  const pairs: [KnowledgeDoc, KnowledgeDoc][] = [];
  const docsById = index.byId;
  const visited = new Set<string>();
  for (const [sourceId, relations] of index.relations) {
    const source = docsById.get(sourceId);
    if (!source || source.kind !== "note") continue;
    for (const relation of relations) {
      if (relation.score < 0.2) continue;
      const key = pairKey(sourceId, relation.targetId);
      if (visited.has(key)) continue;
      visited.add(key);
      const target = docsById.get(relation.targetId);
      if (!target || target.kind !== "note") continue;
      pairs.push([source, target]);
    }
  }

  pairs.sort((a, b) => b[0].wordCount + b[1].wordCount - (a[0].wordCount + a[1].wordCount));
  for (const [left, right] of pairs.slice(0, 60)) {
    const key = pairKey(left.id, right.id);
    if (seen.has(key)) continue;
    const score = jaccard(shingleOf(left), shingleOf(right));
    if (score < 0.55) continue;
    seen.add(key);
    results.push(
      suggestion({
        kind: "duplicate",
        agent: "reviewer",
        docId: left.id,
        relatedDocId: right.id,
        title: `“${left.title}” overlaps “${right.title}”`,
        detail: `${Math.round(score * 100)}% of their wording matches. Review both before merging or deleting one; NTS will not merge notes automatically.`,
        evidence: [`${left.title}: ${firstSentence(left)}`, `${right.title}: ${firstSentence(right)}`],
        confidence: Math.min(0.95, 0.5 + score / 2),
      }),
    );
    if (results.length >= 6) break;
  }

  // Same title in different notebooks is not a duplicate, but it is a hazard
  // for wikilinks, which resolve by name.
  const byTitle = new Map<string, KnowledgeDoc[]>();
  for (const doc of notesOf(index)) {
    const key = fold(doc.title.trim());
    if (!key) continue;
    const list = byTitle.get(key) ?? [];
    list.push(doc);
    byTitle.set(key, list);
  }
  for (const [key, docs] of byTitle) {
    if (docs.length < 2 || seen.has(pairKey(docs[0].id, docs[1].id))) continue;
    results.push(
      suggestion({
        kind: "duplicate",
        agent: "reviewer",
        docId: docs[0].id,
        relatedDocId: docs[1].id,
        title: `${docs.length} notes are named “${docs[0].title}”`,
        detail:
          "Wikilinks resolve by name, so these notes can be confused with each other. Rename one or keep them distinct with folder-qualified links.",
        evidence: docs.slice(0, 3).map((doc) => `${doc.title} — ${doc.folder || "Inbox"}`),
        confidence: 0.45,
      }),
    );
    if (results.length >= 8) break;
  }

  return results;
}

const NEGATION = /\b(no|nunca|jamas|tampoco|not|never|cannot|can't|isn't|aren't|doesn't|does not|don't|deprecated|removed|unsupported|no longer|ya no)\b/i;

export function detectContradictions(index: KnowledgeIndex): Suggestion[] {
  const results: Suggestion[] = [];
  const docsById = index.byId;
  const pairs: [KnowledgeDoc, KnowledgeDoc, number][] = [];
  const visited = new Set<string>();
  for (const [sourceId, relations] of index.relations) {
    for (const relation of relations) {
      if (relation.score < 0.18) continue;
      const key = pairKey(sourceId, relation.targetId);
      if (visited.has(key)) continue;
      visited.add(key);
      const left = docsById.get(sourceId);
      const right = docsById.get(relation.targetId);
      if (!left || !right || left.kind !== "note" || right.kind !== "note") continue;
      pairs.push([left, right, relation.score]);
    }
  }
  pairs.sort((a, b) => b[2] - a[2]);

  for (const [left, right] of pairs.slice(0, 18)) {
    const leftSentences = splitSentences(markdownToPlain(left.text)).slice(0, 40);
    const rightSentences = splitSentences(markdownToPlain(right.text)).slice(0, 40);
    let best: { left: string; right: string; overlap: number } | null = null;

    for (const a of leftSentences) {
      const aTokens = new Set(tokenize(a).filter((token) => token.length > 3));
      if (aTokens.size < 5) continue;
      const aNegated = NEGATION.test(a);
      for (const b of rightSentences) {
        if (aNegated === NEGATION.test(b)) continue;
        const bTokens = new Set(tokenize(b).filter((token) => token.length > 3));
        let shared = 0;
        for (const token of aTokens) if (bTokens.has(token)) shared++;
        const overlap = shared / Math.min(aTokens.size, bTokens.size);
        if (shared >= 4 && overlap >= 0.5 && (!best || overlap > best.overlap)) {
          best = { left: a, right: b, overlap };
        }
      }
    }

    if (best) {
      results.push(
        suggestion({
          kind: "contradiction",
          agent: "reviewer",
          docId: left.id,
          relatedDocId: right.id,
          title: `Possible contradiction: “${left.title}” vs “${right.title}”`,
          detail:
            "One note affirms and the other negates a closely related claim. Check dates and sources before changing either note.",
          evidence: [truncate(best.left, 220), truncate(best.right, 220)],
          confidence: 0.35 + best.overlap * 0.2,
        }),
      );
    }
    if (results.length >= 4) break;
  }
  return results;
}

/* ------------------------------------------------------------------------- */
/* Researcher: gaps + open questions                                          */
/* ------------------------------------------------------------------------- */

export function detectGaps(index: KnowledgeIndex): Suggestion[] {
  const results: Suggestion[] = [];
  const notes = notesOf(index);
  const byTitle = noteTitleMap(index);

  for (const doc of notes) {
    const relations = index.relations.get(doc.id) ?? [];
    if (doc.wordCount < 80 && (relations.length >= 2 || /untitled/i.test(doc.title))) {
      results.push(
        suggestion({
          kind: "gap",
          agent: "researcher",
          docId: doc.id,
          title: `“${doc.title}” is a stub with ${relations.length} related notes`,
          detail:
            "This note is short for the amount of context around it. Add a definition, the decision, and the next step.",
          evidence: [firstSentence(doc)],
          confidence: 0.6,
          payload: {
            questions: [
              `What is ${doc.title} in one paragraph?`,
              `Which decisions about ${doc.title} are still open?`,
              `Which notes or sources support ${doc.title}?`,
            ],
          },
        }),
      );
    }
    if (results.length >= 3) break;
  }

  for (const doc of notes) {
    const targets = extractWikiLinks(doc.text).slice(0, 6);
    for (const target of targets) {
      const key = fold(target.trim());
      if (key.length < 3 || byTitle.has(key)) continue;
      results.push(
        suggestion({
          kind: "gap",
          agent: "researcher",
          docId: doc.id,
          title: `Missing note: “${target}”`,
          detail: `“${doc.title}” links to this note, but it does not exist yet. Create it as a draft or research the topic first.`,
          evidence: [`Linked from: ${doc.title}`],
          confidence: 0.7,
          payload: { questions: [`What should “${target}” contain?`, `Where is “${target}” referenced and why?`] },
        }),
      );
      if (results.length >= 7) break;
    }
    if (results.length >= 7) break;
  }

  for (const doc of notes) {
    const questions = openQuestions(doc.text).slice(0, 3);
    if (questions.length < 2) continue;
    results.push(
      suggestion({
        kind: "gap",
        agent: "researcher",
        docId: doc.id,
        title: `${questions.length} unresolved questions in “${doc.title}”`,
        detail: "The note records questions or TODOs without an answer. Turn them into a research brief or resolve them in the note.",
        evidence: questions,
        confidence: 0.55,
        payload: { questions },
      }),
    );
    if (results.length >= 10) break;
  }

  const conceptIdeas = [...index.concepts.values()]
    .filter((concept) => concept.kind !== "tag" && concept.docIds.length >= 3)
    .filter((concept) => !notes.some((doc) => fold(doc.title).includes(fold(concept.label))))
    .sort((a, b) => b.docIds.length - a.docIds.length)
    .slice(0, 2);
  for (const concept of conceptIdeas) {
    results.push(
      suggestion({
        kind: "gap",
        agent: "researcher",
        docId: concept.docIds[0],
        title: `“${concept.label}” appears in ${concept.docIds.length} notes but has no dedicated note`,
        detail: "A recurring concept without a home note is a good candidate for a definition or a research brief.",
        evidence: concept.docIds
          .slice(0, 3)
          .map((id) => index.byId.get(id)?.title ?? "")
          .filter(Boolean),
        confidence: 0.5,
        payload: {
          conceptId: concept.id,
          questions: [`What is ${concept.label}?`, `How is ${concept.label} used across these notes?`],
        },
      }),
    );
  }

  return results;
}

/* ------------------------------------------------------------------------- */
/* Updater: stale content                                                     */
/* ------------------------------------------------------------------------- */

const STALE_HINTS = /\b(deprecated|legacy|version|api|install|setup|tutorial|migration|breaking change)\b/i;

export function detectStale(index: KnowledgeIndex): Suggestion[] {
  const results: Suggestion[] = [];
  for (const doc of notesOf(index)) {
    const plain = markdownToPlain(doc.text);
    const years = [...plain.matchAll(/\b(20\d{2})\b/g)].map((match) => Number(match[1]));
    const newest = years.length ? Math.max(...years) : 0;
    if (!newest || newest >= CURRENT_YEAR - 1) continue;
    if (!STALE_HINTS.test(plain)) continue;
    const versions = [...plain.matchAll(/\bv?\d+\.\d+(?:\.\d+)?\b/g)].map((match) => match[0]).slice(0, 3);
    results.push(
      suggestion({
        kind: "stale",
        agent: "updater",
        docId: doc.id,
        title: `“${doc.title}” may be out of date`,
        detail: `It references ${newest}${versions.length ? ` and ${versions.join(", ")}` : ""}. Verify against current docs before relying on it.`,
        evidence: [truncate(plain, 220)],
        confidence: 0.45,
        payload: { questions: [`Is ${doc.title} still accurate in ${CURRENT_YEAR}?`, `What changed since ${newest}?`] },
      }),
    );
    if (results.length >= 5) break;
  }
  return results;
}

/* ------------------------------------------------------------------------- */
/* Connector + organizer                                                      */
/* ------------------------------------------------------------------------- */

export function suggestLinks(index: KnowledgeIndex): Suggestion[] {
  const results: Suggestion[] = [];
  const docsById = index.byId;
  for (const doc of notesOf(index)) {
    const relations = index.relations.get(doc.id) ?? [];
    if (!relations.length) continue;
    const linked = existingLinkKeys(index, doc);
    const target = relations.find((relation) => {
      const related = docsById.get(relation.targetId);
      return related && related.kind === "note" && !linked.has(related.id);
    });
    if (!target) continue;
    const related = docsById.get(target.targetId);
    if (!related) continue;
    const shared = target.shared
      .map((token) => index.concepts.get(`phrase:${token}`)?.label ?? token)
      .slice(0, 4);
    results.push(
      suggestion({
        kind: "link",
        agent: "connector",
        docId: doc.id,
        relatedDocId: related.id,
        title: `Link “${doc.title}” to “${related.title}”`,
        detail: `They share ${shared.length ? shared.join(", ") : "several terms"}. Accepting adds a wikilink at the end of the note, after a snapshot.`,
        evidence: [firstSentence(doc), firstSentence(related)],
        confidence: Math.min(0.85, 0.35 + target.score),
        payload: { linkTo: related.title },
      }),
    );
    if (results.length >= 10) break;
  }
  return results;
}

export function suggestTags(index: KnowledgeIndex): Suggestion[] {
  const results: Suggestion[] = [];
  for (const doc of notesOf(index)) {
    if (doc.tags.length >= 2) continue;
    const ids = index.conceptsByDoc.get(doc.id) ?? [];
    const candidates = ids
      .map((id) => index.concepts.get(id))
      .filter((concept): concept is NonNullable<typeof concept> => !!concept)
      .filter((concept) => concept.kind !== "tag" && concept.docIds.length >= 2);
    if (!candidates.length) continue;
    const tags = candidates.slice(0, 2).map((concept) => concept.label.replace(/\s+/g, "-").toLowerCase());
    if (!tags.length) continue;
    results.push(
      suggestion({
        kind: "tag",
        agent: "organizer",
        docId: doc.id,
        title: `Tag “${doc.title}” with ${tags.map((tag) => `#${tag}`).join(", ")}`,
        detail: "These concepts recur in other notes. Tags are a reversible change and do not alter the note body.",
        evidence: candidates.slice(0, 3).map((concept) => `${concept.label} — ${concept.docIds.length} notes`),
        confidence: 0.42,
        payload: { tags },
      }),
    );
    if (results.length >= 8) break;
  }
  return results;
}

/**
 * Auto-organizer: files a note that has no folder where its strongest related
 * notes already live. It only proposes an existing folder path; the move is a
 * metadata change and the note body is never touched.
 */
export function suggestFolders(index: KnowledgeIndex): Suggestion[] {
  const results: Suggestion[] = [];
  for (const doc of notesOf(index)) {
    if (doc.folder) continue;
    const folders = new Map<string, { score: number; titles: string[] }>();
    for (const relation of (index.relations.get(doc.id) ?? []).slice(0, 5)) {
      if (relation.score < 0.12) continue;
      const related = index.byId.get(relation.targetId);
      if (!related || related.kind !== "note" || !related.folder) continue;
      const entry = folders.get(related.folder) ?? { score: 0, titles: [] };
      entry.score += relation.score;
      if (!entry.titles.includes(related.title)) entry.titles.push(related.title);
      folders.set(related.folder, entry);
    }
    if (!folders.size) continue;
    const [folder, best] = [...folders.entries()].sort(
      (a, b) => b[1].score - a[1].score || a[0].localeCompare(b[0]),
    )[0];
    // One weak relation is not enough to reorganize a note.
    if (best.score < 0.3) continue;
    results.push(
      suggestion({
        kind: "folder",
        agent: "organizer",
        docId: doc.id,
        title: `File “${doc.title}” under “${folder}”`,
        detail: `This note has no folder. ${
          best.titles.length === 1 ? "One related note" : `${best.titles.length} related notes`
        } already ${best.titles.length === 1 ? "lives" : "live"} in “${folder}”. Moving it changes only the folder; the body stays the same.`,
        evidence: best.titles.slice(0, 3).map((title) => `${title} — ${folder}`),
        confidence: Math.min(0.78, 0.4 + best.score / 2),
        payload: { folder },
      }),
    );
    if (results.length >= 5) break;
  }
  return results;
}

const MIN_CONCEPT_FOLDER_NOTES = 4;
const MAX_CONCEPT_FOLDER_MOVES = 12;
const MAX_CONCEPT_FOLDERS = 8;

function conceptFolderName(label: string): string {
  const clean = label
    .replace(/[\\/:*?"<>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
  if (clean.length < 2) return "";
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

/**
 * Builds a concept folder inside AI Brain from the user's own notes. The user's
 * notes are read only: nothing is moved, and the derived concept note links
 * back to them.
 */
export function suggestConceptFolders(index: KnowledgeIndex, rootFolder = "AI Brain"): Suggestion[] {
  const root = rootFolder.trim() || "AI Brain";
  const candidates: { concept: Concept; docs: KnowledgeDoc[] }[] = [];
  for (const concept of index.concepts.values()) {
    if (concept.kind === "tag") continue;
    // Long phrases make poor folder names; keep concepts to three words or fewer.
    if (concept.label.trim().split(/\s+/).length > 3) continue;
    const docs: KnowledgeDoc[] = [];
    for (const docId of concept.docIds) {
      const doc = index.byId.get(docId);
      if (!doc || doc.kind !== "note" || doc.noteId === undefined) continue;
      if (isFolderInside(doc.folder, root)) continue;
      docs.push(doc);
    }
    if (docs.length < MIN_CONCEPT_FOLDER_NOTES) continue;
    candidates.push({ concept, docs });
  }
  const words = (label: string) => label.trim().split(/\s+/).length;
  candidates.sort(
    (a, b) =>
      b.docs.length - a.docs.length ||
      words(a.concept.label) - words(b.concept.label) ||
      b.concept.mentions - a.concept.mentions,
  );

  const claimed = new Set<string>();
  const results: Suggestion[] = [];
  for (const candidate of candidates) {
    const docs = candidate.docs.filter((doc) => !claimed.has(doc.id)).slice(0, MAX_CONCEPT_FOLDER_MOVES);
    if (docs.length < MIN_CONCEPT_FOLDER_NOTES) continue;
    const folder = conceptFolderName(candidate.concept.label);
    if (!folder) continue;
    for (const doc of docs) claimed.add(doc.id);
    const label = candidate.concept.label.trim();
    const links = docs.map((doc) => {
      const sentence = splitSentences(markdownToPlain(doc.text))[0] ?? "";
      return `- [[${doc.title}]]${sentence ? ` — ${truncate(sentence, 140)}` : ""}`;
    });
    const draftBody = [
      `# Concept — ${label}`,
      `> Built from ${docs.length} notes outside AI Brain. Links point back to the originals; nothing was moved.`,
      "",
      "## Notes",
      "",
      ...links,
      "",
    ].join("\n");
    results.push(
      suggestion({
        kind: "cluster",
        agent: "organizer",
        docId: docs[0].id,
        title: `Create “${folder}” in AI Brain from ${docs.length} notes about “${label}”`,
        detail: `These notes share the concept “${label}”. Accepting creates the folder inside AI Brain with a concept note that links back to them; your notes are not moved or edited.`,
        evidence: docs.slice(0, 3).map((doc) => doc.title),
        confidence: Math.min(0.8, 0.45 + docs.length / 40),
        payload: {
          folder,
          docIds: docs.map((doc) => doc.id),
          draftTitle: `Concept — ${truncate(label, 100)}`,
          draftBody,
          tags: ["concept-folder"],
        },
      }),
    );
    if (results.length >= MAX_CONCEPT_FOLDERS) break;
  }
  return results;
}

/* ------------------------------------------------------------------------- */
/* Summarizer + writer                                                        */
/* ------------------------------------------------------------------------- */

function sectionPreview(doc: KnowledgeDoc, maxSections = 6): { heading: string; line: string }[] {
  const lines = doc.text.split(/\r?\n/);
  const sections: { heading: string; line: string }[] = [];
  let heading = "";
  let buffer: string[] = [];
  const flush = () => {
    const text = buffer.join(" ").trim();
    if (heading && text) {
      const sentences = splitSentences(markdownToPlain(text));
      sections.push({ heading, line: sentences[0] ?? truncate(text, 140) });
    }
    buffer = [];
  };
  for (const line of lines) {
    const match = /^#{2,3}\s+(.+)$/.exec(line);
    if (match) {
      flush();
      heading = match[1].trim();
      continue;
    }
    if (heading && line.trim()) buffer.push(line);
  }
  flush();
  return sections.slice(0, maxSections);
}

export function synthesizeConcepts(index: KnowledgeIndex): Suggestion[] {
  const results: Suggestion[] = [];
  const concepts = [...index.concepts.values()]
    .filter((concept) => concept.kind !== "tag" && concept.docIds.length >= 3)
    .sort((a, b) => b.docIds.length - a.docIds.length)
    .slice(0, 8);

  for (const concept of concepts) {
    const docs = concept.docIds
      .map((id) => index.byId.get(id))
      .filter((doc): doc is KnowledgeDoc => !!doc && doc.kind === "note");
    if (docs.length < 3) continue;
    let links = 0;
    for (let i = 0; i < docs.length; i++) {
      const relations = index.relations.get(docs[i].id) ?? [];
      links += relations.filter((relation) => concept.docIds.includes(relation.targetId)).length;
    }
    const density = links / Math.max(1, docs.length);
    if (density >= 1.4) continue;

    const bullets = docs.slice(0, 8).map((doc) => `- **${doc.title}** — ${firstSentence(doc)}`);
    const body = `# Synthesis — ${concept.label}\n\n> Generated locally from ${docs.length} notes. Review and edit before saving.\n\n## What the notes say\n\n${bullets.join("\n")}\n\n## Questions to close\n\n- What is the current decision about ${concept.label}?\n- Which source is authoritative for ${concept.label}?\n`;

    results.push(
      suggestion({
        kind: "synthesis",
        agent: "summarizer",
        docId: docs[0].id,
        title: `Synthesize “${concept.label}” across ${docs.length} notes`,
        detail: "These notes share a concept but are barely linked. Create a draft synthesis note, then edit it as your own.",
        evidence: docs.slice(0, 3).map((doc) => doc.title),
        confidence: 0.5,
        payload: {
          conceptId: concept.id,
          draftTitle: `Synthesis — ${concept.label}`,
          draftBody: body,
        },
      }),
    );
    if (results.length >= 3) break;
  }
  return results;
}

export function suggestSummaries(index: KnowledgeIndex): Suggestion[] {
  const results: Suggestion[] = [];
  for (const doc of notesOf(index)) {
    if (doc.wordCount < 450) continue;
    if (/(^|\n)#{1,3}\s*(summary|resumen|tl;dr)/i.test(doc.text)) continue;
    const sections = sectionPreview(doc);
    if (sections.length < 2) continue;
    const body = `# ${doc.title}\n\n## Summary\n\n${sections
      .map((section) => `- **${section.heading}** — ${section.line}`)
      .join("\n")}\n\n_Source note: ${doc.title}_\n`;
    results.push(
      suggestion({
        kind: "summary",
        agent: "writer",
        docId: doc.id,
        title: `Draft a summary of “${doc.title}”`,
        detail: "The note is long and has no summary section. The draft is extractive: every line comes from the note's own headings.",
        evidence: sections.slice(0, 3).map((section) => `${section.heading}: ${truncate(section.line, 120)}`),
        confidence: 0.55,
        payload: { draftTitle: `Summary — ${doc.title}`, draftBody: body },
      }),
    );
    if (results.length >= 3) break;
  }
  return results;
}

/* ------------------------------------------------------------------------- */
/* Programmer: code smells                                                    */
/* ------------------------------------------------------------------------- */

const RISKY_COMMAND = /\b(rm\s+-rf|drop\s+table|delete\s+from\s+\w+\s*(?:;|$)|git\s+push\s+--force|--force\b|chmod\s+777|sudo\s+)/i;

export function findCodeIssues(index: KnowledgeIndex): Suggestion[] {
  const results: Suggestion[] = [];
  for (const doc of notesOf(index)) {
    const blocks = extractCodeBlocks(doc.text);
    for (const block of blocks) {
      const lines = block.code.split(/\r?\n/).filter((line) => line.trim()).length;
      if (RISKY_COMMAND.test(block.code)) {
        results.push(
          suggestion({
            kind: "code",
            agent: "programmer",
            docId: doc.id,
            title: `Review a risky command in “${doc.title}”`,
            detail: "The note contains a destructive or privileged command. Add a warning and a safe alternative before copying it.",
            evidence: [truncate(block.code, 220)],
            confidence: 0.6,
          }),
        );
      } else if (lines >= 6 && tokenize(block.before).length < 10) {
        results.push(
          suggestion({
            kind: "code",
            agent: "programmer",
            docId: doc.id,
            title: `Unexplained code in “${doc.title}”`,
            detail: "A code block is not introduced by any explanation. Add what it does, when to run it, and its expected output.",
            evidence: [truncate(block.code, 220)],
            confidence: 0.4,
          }),
        );
      }
      if (results.length >= 6) return results;
    }
  }
  return results;
}

/* ------------------------------------------------------------------------- */
/* Importer: connect imported sources to notes                                */
/* ------------------------------------------------------------------------- */

export function analyzeSources(index: KnowledgeIndex): Suggestion[] {
  const results: Suggestion[] = [];
  const docsById = index.byId;
  for (const source of index.docs.filter((doc) => doc.kind === "source")) {
    const relations = (index.relations.get(source.id) ?? []).filter(
      (relation) => docsById.get(relation.targetId)?.kind === "note",
    );
    if (!relations.length) continue;
    const target = docsById.get(relations[0].targetId);
    if (!target) continue;
    results.push(
      suggestion({
        kind: "link",
        agent: "importer",
        docId: source.id,
        relatedDocId: target.id,
        title: `“${source.title}” adds context to “${target.title}”`,
        detail: "Link the imported source from the note so its provenance stays visible. Accepting adds the source reference to the note.",
        evidence: [firstSentence(source)],
        confidence: Math.min(0.8, 0.35 + relations[0].score),
        payload: { linkTo: `Source: ${source.title}` },
      }),
    );
    if (results.length >= 5) break;
  }
  return results;
}

const DECISION_LINE =
  /\b(decid(?:ed|imos|ir|ión)|decision|acord(?:amos|ado)|elegimos|we chose|chose|conclusion|conclusión|next step|siguiente paso)\b/i;

/**
 * Turns an imported source into a reviewable Markdown draft with provenance.
 * The draft is extractive: every bullet is a line from the source, never an
 * invention, and no note is created until the user accepts it.
 */
export function distillSources(index: KnowledgeIndex): Suggestion[] {
  const results: Suggestion[] = [];
  const noteTitles = new Set(notesOf(index).map((doc) => fold(doc.title.trim())));

  for (const source of index.docs.filter((doc) => doc.kind === "source")) {
    if (source.wordCount < 60) continue;
    const draftTitle = truncate(source.title.trim(), 120) || "Imported source";
    if (noteTitles.has(fold(draftTitle))) continue;

    const sentences = splitSentences(markdownToPlain(source.text)).filter(
      (sentence) => sentence.length >= 35 && sentence.length <= 300,
    );
    const unique = new Map<string, string>();
    for (const sentence of sentences) {
      const key = fold(sentence).replace(/[^a-z0-9]+/g, " ").trim();
      if (key && !unique.has(key)) unique.set(key, sentence);
    }
    const all = [...unique.values()];
    const keyPoints = all.slice(0, 5);
    const decisions = all.filter((sentence) => DECISION_LINE.test(sentence)).slice(0, 4);
    const questions = openQuestions(source.text).slice(0, 5);
    if (!keyPoints.length && !decisions.length && !questions.length) continue;

    const related = (index.relations.get(source.id) ?? [])
      .filter((relation) => index.byId.get(relation.targetId)?.kind === "note")
      .slice(0, 3)
      .map((relation) => index.byId.get(relation.targetId))
      .filter((doc): doc is KnowledgeDoc => doc !== undefined);

    const code = extractCodeBlocks(source.text)
      .slice(0, 2)
      .map((block) => `\`\`\`${block.language || "text"}\n${block.code.trim().slice(0, 1200)}\n\`\`\``);

    const captured = new Date(source.updatedAt).toISOString().slice(0, 10);
    const sourceLabel = source.sourceKind ?? "imported source";
    const sections = [
      `# ${draftTitle}`,
      `> Distilled from ${sourceLabel} “${source.title}”, captured ${captured}. The original stays in Brain Graph IA → Sources.`,
    ];
    if (keyPoints.length) sections.push(`## Key points\n\n${keyPoints.map((line) => `- ${line}`).join("\n")}`);
    if (decisions.length) sections.push(`## Decisions\n\n${decisions.map((line) => `- ${line}`).join("\n")}`);
    if (questions.length) sections.push(`## Open questions\n\n${questions.map((line) => `- ${line}`).join("\n")}`);
    if (code.length) sections.push(`## Code and commands\n\n${code.join("\n\n")}`);
    if (related.length) sections.push(`## Related notes\n\n${related.map((doc) => `- [[${doc.title}]]`).join("\n")}`);
    sections.push(
      `## Source\n\n- Origin: ${truncate(source.origin ?? source.sourceId ?? "Imported source", 180)}\n- Captured: ${captured}\n- Source ID: ${source.id}`,
    );

    results.push(
      suggestion({
        kind: "summary",
        agent: "importer",
        docId: source.id,
        relatedDocId: related[0]?.id,
        title: `Draft a knowledge note from “${source.title}”`,
        detail:
          "The Importer can turn this source into a Markdown note with provenance, key points, decisions and open questions. Every line is quoted from the source; nothing is written until you accept the draft.",
        evidence: keyPoints.slice(0, 2),
        confidence: 0.6,
        payload: {
          draftTitle,
          draftBody: `${sections.join("\n\n")}\n`,
          tags: [...new Set(["source-note", source.sourceKind ?? "imported"])],
        },
      }),
    );
    if (results.length >= 3) break;
  }
  return results;
}
