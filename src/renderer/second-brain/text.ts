/**
 * Text processing for the local knowledge engine: folding, tokenization,
 * chunking, wikilinks, secrets and shingles. Pure functions, no DOM APIs.
 */

import { clamp, hashText } from "./ids";

/** Spanish + English function words. Kept small on purpose: BM25 already
 * suppresses frequent terms, and over-filtering destroys short notes. */
const STOPWORDS = new Set(
  `a al algo algun alguna algunas alguno algunos ante antes aquel aquella aquellas aquello aquellos aqui asi aun aunque cada casi como con contra cual cuales cuando de del demas desde donde dos el ella ellas ello ellos en entre era eran eres es esa esas ese eso esos esta estaba estan estar estas este esto estos estoy fue fueron ha habia han hasta hay la las le les lo los mas me mi mia mientras mis mucho muy nada ni no nos nosotros nuestra nuestro o os otra otras otro otros para pero poco por porque puede pueden que quien quienes se sea segun ser si sin sobre son soy su sus tal tambien tan tanto te tiene tienen todo todos tu tus un una unas uno unos usted ustedes y ya yo
  about above after again against all also am an and any are as at be because been before being below between both but by can could did do does doing down during each few for from further had has have having he her here hers herself him himself his how i if in into is it its itself just me more most my myself no nor not now of off on once only or other our ours ourselves out over own same she should so some such than that the their theirs them themselves then there these they this those through to too under until up very was we were what when where which while who whom why will with would you your yours yourself yourselves`.split(
    /\s+/,
  ),
);

export function isStopword(token: string): boolean {
  return STOPWORDS.has(token);
}

/** NFKC + lowercase + accent folding. Keeps ñ -> n, as Spanish search expects. */
export function fold(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

interface Segment {
  segment: string;
  isWordLike?: boolean;
}

const segmenter = (() => {
  const IntlWithSegmenter = Intl as unknown as {
    Segmenter?: new (locale: string, options: { granularity: string }) => {
      segment: (value: string) => Iterable<Segment>;
    };
  };
  try {
    return IntlWithSegmenter.Segmenter
      ? new IntlWithSegmenter.Segmenter("es", { granularity: "word" })
      : null;
  } catch {
    return null;
  }
})();

const WORD_FALLBACK = /[\p{L}\p{N}][\p{L}\p{N}+#._-]*/gu;

/** Word tokens in original casing, punctuation stripped at the edges. */
export function words(value: string): string[] {
  if (segmenter) {
    const result: string[] = [];
    for (const part of segmenter.segment(value)) {
      if (part.isWordLike === false) continue;
      const token = part.segment.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
      if (token) result.push(token);
    }
    return result;
  }
  return (value.match(WORD_FALLBACK) ?? []).map((token) =>
    token.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""),
  ).filter(Boolean);
}

/** Folded, singular-ish token used in the inverted index. */
export function canonical(token: string): string {
  const folded = fold(token);
  if (folded.length > 4 && folded.endsWith("ies")) return `${folded.slice(0, -3)}y`;
  if (folded.length > 4 && folded.endsWith("es")) return folded.slice(0, -2);
  if (folded.length > 3 && folded.endsWith("s") && !folded.endsWith("ss")) return folded.slice(0, -1);
  return folded;
}

export function tokenize(value: string): string[] {
  return words(value).map(canonical).filter((token) => token.length > 1 || /\d/.test(token));
}

/** Tokens worth reading as concepts: no function words, no bare numbers. */
export function contentTokens(value: string): string[] {
  return tokenize(value).filter((token) => !isStopword(token) && token.length > 2 && !/^[\d._-]+$/.test(token));
}

/** True when a folder path is the root itself or one of its subfolders. */
export function isFolderInside(folder: string | undefined, root: string): boolean {
  const target = fold(folder ?? "").trim();
  const base = fold(root ?? "").trim();
  if (!base) return false;
  return target === base || target.startsWith(`${base}/`);
}

export function countWords(value: string): number {
  return words(value).length;
}

export function splitSentences(value: string): string[] {
  return value
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+(?=[A-ZÁÉÍÓÚÑ¿¡"“])/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 12);
}

export function truncate(value: string, max: number): string {
  const clean = value.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${cut.slice(0, space > max * 0.6 ? space : max).trim()}…`;
}

export function stripFrontmatter(value: string): string {
  return value.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
}

export function stripCode(value: string): string {
  return value.replace(/```[\s\S]*?```/g, " ").replace(/`[^`\n]+`/g, " ");
}

export function markdownToPlain(value: string): string {
  return stripCode(stripFrontmatter(value))
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\d+\.\s+/gm, "")
    .replace(/[*_~>#|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export interface Heading {
  level: number;
  text: string;
  line: number;
}

export function extractHeadings(value: string): Heading[] {
  const headings: Heading[] = [];
  value.split(/\r?\n/).forEach((line, index) => {
    const match = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (match) headings.push({ level: match[1].length, text: match[2].trim(), line: index });
  });
  return headings;
}

/** `[[Note]]`, `[[Note|alias]]` and the editor's @note convention. */
export function extractWikiLinks(value: string): string[] {
  const targets: string[] = [];
  const pattern = /\[\[([^\]|#\n]+)(?:[|#][^\]\n]*)?\]\]|(?<![\w.])@"([^"\n]+)"|(?<![\w.])@([^\s@]+)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(value)) !== null) {
    const target = (match[1] || match[2] || match[3] || "").trim();
    if (target) targets.push(target.replace(/[.,;:!?)\]}"']+$/, ""));
  }
  return [...new Set(targets)];
}

export interface CodeBlock {
  language: string;
  code: string;
  start: number;
  end: number;
  before: string;
}

export function extractCodeBlocks(value: string): CodeBlock[] {
  const blocks: CodeBlock[] = [];
  const pattern = /```([^\n`]*)\n([\s\S]*?)```/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(value)) !== null) {
    blocks.push({
      language: match[1].trim().split(/\s+/)[0] || "text",
      code: match[2],
      start: match.index,
      end: match.index + match[0].length,
      before: value.slice(Math.max(0, match.index - 260), match.index),
    });
  }
  return blocks;
}

/** Sentences carrying an explicit open question or unfinished work. */
export function openQuestions(value: string): string[] {
  const questions = new Set<string>();
  for (const sentence of splitSentences(markdownToPlain(value))) {
    if (/\?$/.test(sentence) && sentence.length > 18) questions.add(truncate(sentence, 220));
  }
  const marker = /\b(TODO|FIXME|TBD|pendiente|por definir|por investigar|sin resolver|open question)\b[:\s-]*(.{0,160})/gi;
  let match: RegExpExecArray | null;
  while ((match = marker.exec(value)) !== null) {
    const detail = match[2].trim();
    if (detail) questions.add(truncate(`${match[1]}: ${detail}`, 220));
  }
  return [...questions].slice(0, 6);
}

const SECRET_RULES: { label: string; pattern: RegExp; replace?: (match: string) => string }[] = [
  {
    label: "PRIVATE KEY",
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  },
  { label: "AWS KEY", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { label: "GITHUB TOKEN", pattern: /\bgh[pousr]_[A-Za-z0-9]{30,}\b/g },
  { label: "GITHUB TOKEN", pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g },
  { label: "API KEY", pattern: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/g },
  { label: "STRIPE KEY", pattern: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g },
  { label: "SLACK TOKEN", pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g },
  { label: "JWT", pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g },
  {
    label: "AUTH HEADER",
    pattern: /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{16,}/g,
    replace: (match) => `${match.split(/\s+/)[0]} [REDACTED]`,
  },
  {
    label: "CREDENTIAL",
    pattern: /\b(api[_-]?key|access[_-]?key|secret|token|password|passwd|client[_-]?secret)\b(\s*[:=]\s*)["']?([A-Za-z0-9_\-./+=]{8,})["']?/gi,
    replace: (match) => match.replace(/[:=]\s*["']?[A-Za-z0-9_\-./+=]{8,}["']?$/, ": [REDACTED]"),
  },
  {
    label: "CONNECTION STRING",
    pattern: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^\s"'`]+/gi,
    replace: () => "[REDACTED: CONNECTION STRING]",
  },
];

export interface RedactionResult {
  text: string;
  count: number;
  labels: string[];
}

/** Redacts credential-shaped strings before anything is stored or indexed. */
export function redactSecrets(value: string): RedactionResult {
  let text = value;
  let count = 0;
  const labels = new Set<string>();
  for (const rule of SECRET_RULES) {
    text = text.replace(rule.pattern, (match) => {
      count++;
      labels.add(rule.label);
      if (rule.replace) return rule.replace(match);
      return `[REDACTED: ${rule.label}]`;
    });
  }
  return { text, count, labels: [...labels] };
}

export interface ChunkDraft {
  heading: string;
  text: string;
}

const MAX_CHUNK_WORDS = 180;

/** Structure-first chunking: headings and blank lines, merged into readable
 * passages with a small overlap. Fenced code is never split. */
export function chunkDocument(value: string): ChunkDraft[] {
  const withoutFrontmatter = stripFrontmatter(value);
  const lines = withoutFrontmatter.split(/\r?\n/);
  const blocks: { heading: string; text: string }[] = [];
  let heading = "";
  let buffer: string[] = [];
  let inCode = false;

  const flush = () => {
    const text = buffer.join("\n").trim();
    if (text) blocks.push({ heading, text });
    buffer = [];
  };

  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inCode = !inCode;
      buffer.push(line);
      continue;
    }
    if (inCode) {
      buffer.push(line);
      continue;
    }
    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(line);
    if (headingMatch) {
      flush();
      heading = headingMatch[2].trim();
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    buffer.push(line);
  }
  flush();

  const chunks: ChunkDraft[] = [];
  for (const block of blocks) {
    const count = countWords(block.text);
    if (count <= MAX_CHUNK_WORDS * 1.5) {
      chunks.push({ heading: block.heading, text: block.text });
      continue;
    }
    const sentences = block.text.match(/[^.!?\n]+[.!?]?/g) ?? [block.text];
    let current: string[] = [];
    let currentWords = 0;
    for (const sentence of sentences) {
      const sentenceWords = countWords(sentence);
      if (currentWords + sentenceWords > MAX_CHUNK_WORDS && current.length > 0) {
        chunks.push({ heading: block.heading, text: current.join(" ").trim() });
        // 20% overlap keeps a split answer readable from either side.
        const overlap: string[] = [];
        let overlapWords = 0;
        for (let i = current.length - 1; i >= 0 && overlapWords < 36; i--) {
          overlap.unshift(current[i]);
          overlapWords += countWords(current[i]);
        }
        current = overlap;
        currentWords = overlapWords;
      }
      current.push(sentence.trim());
      currentWords += sentenceWords;
    }
    if (current.length) chunks.push({ heading: block.heading, text: current.join(" ").trim() });
  }

  return chunks.filter((chunk) => chunk.text.trim().length > 0);
}

/** Word shingles used for near-duplicate verification. */
export function shingleSet(value: string, size = 5): Set<string> {
  const tokens = contentTokens(markdownToPlain(value));
  const result = new Set<string>();
  if (tokens.length === 0) return result;
  const width = tokens.length < 120 ? 3 : size;
  for (let i = 0; i + width <= tokens.length; i++) {
    result.add(tokens.slice(i, i + width).join(" "));
    if (result.size >= 600) break;
  }
  return result;
}

export function jaccard(left: Set<string>, right: Set<string>): number {
  if (left.size === 0 || right.size === 0) return 0;
  const [small, large] = left.size <= right.size ? [left, right] : [right, left];
  let shared = 0;
  for (const item of small) if (large.has(item)) shared++;
  return shared / (left.size + right.size - shared);
}

export interface KnowledgeSnapshot {
  wordCount: number;
  headingCount: number;
  linkCount: number;
  codeBlocks: number;
  questions: string[];
  completeness: number;
}

export function inspectDocument(value: string): KnowledgeSnapshot {
  const plain = markdownToPlain(value);
  const wordCount = countWords(plain);
  const headingCount = extractHeadings(value).length;
  const linkCount = extractWikiLinks(value).length;
  const codeBlocks = extractCodeBlocks(value);
  const proseWords = countWords(stripCode(value));
  const questions = openQuestions(value);

  let structure = 0.25;
  if (headingCount >= 3) structure = 1;
  else if (headingCount >= 1) structure = 0.6;
  if (questions.length > 0) structure = Math.min(1, structure + 0.1);

  const length = clamp(wordCount / 260, 0, 1);
  const explainedCode =
    codeBlocks.length === 0 ? 1 : proseWords >= 60 ? 0.85 : proseWords >= 25 ? 0.55 : 0.2;
  const links = linkCount > 0 ? 1 : wordCount > 60 ? 0.45 : 0.3;

  return {
    wordCount,
    headingCount,
    linkCount,
    codeBlocks: codeBlocks.length,
    questions,
    completeness: clamp(0.42 * length + 0.26 * structure + 0.2 * explainedCode + 0.12 * links, 0, 1),
  };
}

/** FNV hash of the meaningful body, used to skip unchanged sources. */
export function contentHash(value: string): string {
  return hashText(fold(markdownToPlain(value)));
}
