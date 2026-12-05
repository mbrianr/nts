/**
 * Format-specific importers for the knowledge inbox.
 *
 * A file is never stored as-is: it is parsed into one or more text sources so
 * a conversation export becomes a conversation with message provenance rather
 * than a JSON blob. Unsupported or unrecognised files are reported instead of
 * being indexed as noise.
 */

import type { SourceKind } from "./types";

export type ImportRole = "user" | "assistant" | "system" | "other";

export interface ImportedMessage {
  role: ImportRole;
  text: string;
}

export type ImportFormat =
  | "chatgpt"
  | "claude"
  | "messages"
  | "note"
  | "document"
  | "unsupported";

export interface ParsedSource {
  title: string;
  kind: Extract<SourceKind, "conversation" | "document">;
  origin: string;
  content: string;
  fileType?: string;
  provider?: string;
  capturedAt?: number;
  /** Empty for plain documents; conversation messages are kept so a range can be re-sliced. */
  messages: ImportedMessage[];
}

export interface ParsedFile {
  fileName: string;
  format: ImportFormat;
  /** Human-readable format name shown in the review dialog. */
  label: string;
  sources: ParsedSource[];
  error?: string;
  unsupported?: string;
}

const ROLE_LABEL: Record<ImportRole, string> = {
  user: "User",
  assistant: "Assistant",
  system: "System",
  other: "Other",
};

const BINARY_REASONS: Record<string, string> = {
  pdf: "PDF decoding is not implemented yet. Export the document as Markdown or TXT, or paste its text.",
  docx: "Word documents are not decoded yet. Save the file as Markdown or TXT first.",
  doc: "Legacy Word documents are not decoded yet. Save the file as Markdown or TXT first.",
  xlsx: "Spreadsheets are not decoded yet. Export the sheet as CSV and import that file.",
  xls: "Legacy spreadsheets are not decoded yet. Export the sheet as CSV first.",
  pptx: "Presentations are not decoded yet. Export the slides as text or Markdown.",
  odt: "OpenDocument files are not decoded yet. Export the document as Markdown or TXT.",
  epub: "EPUB files are not decoded yet. Export the book as text first.",
  png: "Images are not read as text. Add the picture to a note instead of a source.",
  jpg: "Images are not read as text. Add the picture to a note instead of a source.",
  jpeg: "Images are not read as text. Add the picture to a note instead of a source.",
  gif: "Images are not read as text. Add the picture to a note instead of a source.",
  webp: "Images are not read as text. Add the picture to a note instead of a source.",
  zip: "Archives are not unpacked by the importer. Extract the Markdown or TXT files and import those.",
  exe: "Executable files cannot be imported as knowledge sources.",
};

function extensionOf(name: string): string {
  const match = /\.([A-Za-z0-9]+)$/.exec(name.trim());
  return match ? match[1].toLowerCase() : "";
}

function baseName(name: string): string {
  return name.replace(/\.[^.]+$/, "").trim() || name.trim();
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Reads text from a string, a parts array or a `{ text }` / `{ content }` object. */
function textOf(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value
      .map((item) => textOf(item))
      .filter((item) => !!item)
      .join("\n");
  }
  const record = asRecord(value);
  if (!record) return "";
  if (typeof record.text === "string") return record.text;
  if (Array.isArray(record.parts)) {
    return record.parts
      .map((item) => textOf(item))
      .filter((item) => !!item)
      .join("\n");
  }
  if (typeof record.content === "string") return record.content;
  return "";
}

function normalizeRole(value: unknown): ImportRole {
  const role = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (role === "user" || role === "human") return "user";
  if (role === "assistant" || role === "ai" || role === "model") return "assistant";
  if (role === "system") return "system";
  return "other";
}

function timestampOf(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value > 1e12 ? Math.round(value) : Math.round(value * 1000);
  }
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

export function formatMessages(messages: ImportedMessage[]): string {
  return messages
    .map((message) => `## ${ROLE_LABEL[message.role]}\n\n${message.text.trim()}`)
    .filter((block) => block.length > 0)
    .join("\n\n");
}

/** Keeps only messages `from`..`to` (1-based, inclusive) and records the range in the origin. */
export function sliceSource(source: ParsedSource, from: number, to: number): ParsedSource {
  const total = source.messages.length;
  if (!total) return source;
  const start = Math.min(Math.max(1, Math.trunc(from) || 1), total);
  const end = Math.min(Math.max(start, Math.trunc(to) || total), total);
  if (start === 1 && end === total) return source;
  return {
    ...source,
    content: formatMessages(source.messages.slice(start - 1, end)),
    origin: `${source.origin} · messages ${start}–${end} of ${total}`,
  };
}

interface ConversationDraft {
  title: string;
  provider: string;
  capturedAt?: number;
  messages: ImportedMessage[];
}

function chatGptMessages(conversation: Record<string, unknown>): ImportedMessage[] {
  const mapping = asRecord(conversation.mapping);
  if (!mapping) return [];
  const ordered: { at: number; order: number; message: ImportedMessage }[] = [];
  Object.values(mapping).forEach((rawNode, order) => {
    const node = asRecord(rawNode);
    const message = asRecord(node?.message);
    if (!message) return;
    const text = textOf(message.content).trim();
    if (!text) return;
    const author = asRecord(message.author);
    ordered.push({
      at: timestampOf(message.create_time) ?? 0,
      order,
      message: { role: normalizeRole(author?.role), text },
    });
  });
  ordered.sort((a, b) => a.at - b.at || a.order - b.order);
  return ordered.map((entry) => entry.message);
}

function claudeMessages(conversation: Record<string, unknown>): ImportedMessage[] {
  const list = conversation.chat_messages;
  if (!Array.isArray(list)) return [];
  const messages: ImportedMessage[] = [];
  for (const raw of list) {
    const message = asRecord(raw);
    if (!message) continue;
    const text = textOf(message.text ?? message.content).trim();
    if (!text) continue;
    messages.push({ role: normalizeRole(message.sender ?? message.role), text });
  }
  return messages;
}

function draftsFromExport(value: unknown): { provider: string; drafts: ConversationDraft[] } | null {
  const root = asRecord(value);
  const list = Array.isArray(value)
    ? value
    : root && Array.isArray(root.conversations)
      ? root.conversations
      : null;
  if (!list || list.length === 0) return null;

  const records = list.map((item) => asRecord(item)).filter((item): item is Record<string, unknown> => !!item);
  const isChatGpt = records.some((item) => !!asRecord(item.mapping));
  const isClaude = !isChatGpt && records.some((item) => Array.isArray(item.chat_messages));
  if (!isChatGpt && !isClaude) return null;

  const drafts: ConversationDraft[] = [];
  records.forEach((record, index) => {
    const messages = isChatGpt ? chatGptMessages(record) : claudeMessages(record);
    if (!messages.length) return;
    const title =
      (typeof record.title === "string" && record.title.trim()) ||
      (typeof record.name === "string" && record.name.trim()) ||
      `Conversation ${index + 1}`;
    drafts.push({
      title,
      provider: isChatGpt ? "ChatGPT" : "Claude",
      capturedAt: timestampOf(record.create_time ?? record.created_at ?? record.updated_at),
      messages,
    });
  });
  return { provider: isChatGpt ? "ChatGPT" : "Claude", drafts };
}

function messagesFromList(list: unknown[]): ImportedMessage[] {
  const messages: ImportedMessage[] = [];
  for (const raw of list) {
    const message = asRecord(raw);
    if (!message) continue;
    const text = textOf(message.content ?? message.text ?? message.message).trim();
    if (!text) continue;
    messages.push({ role: normalizeRole(message.role ?? message.sender), text });
  }
  return messages;
}

function genericConversation(value: unknown, fileName: string): ConversationDraft | null {
  const root = asRecord(value);
  const list = Array.isArray(value)
    ? value
    : root && Array.isArray(root.messages)
      ? root.messages
      : root && Array.isArray(root.chat_messages)
        ? root.chat_messages
        : root && asRecord(root.conversation) && Array.isArray(asRecord(root.conversation)?.messages)
          ? (asRecord(root.conversation)?.messages as unknown[])
          : null;
  if (!list) return null;
  const messages = messagesFromList(list);
  if (!messages.length) return null;
  const title =
    (root && typeof root.title === "string" && root.title.trim()) ||
    (root && typeof root.name === "string" && root.name.trim()) ||
    baseName(fileName);
  return { title, provider: "Other", messages };
}

function conversationSource(draft: ConversationDraft, fileName: string): ParsedSource {
  return {
    title: draft.title,
    kind: "conversation",
    origin: `${draft.provider} export · ${fileName}`,
    provider: draft.provider,
    fileType: "json",
    capturedAt: draft.capturedAt,
    content: formatMessages(draft.messages),
    messages: draft.messages,
  };
}

function documentSource(fileName: string, text: string, fileType?: string, title?: string): ParsedSource {
  return {
    title: title?.trim() || baseName(fileName),
    kind: "document",
    origin: fileName,
    fileType,
    content: text,
    messages: [],
  };
}

function unsupported(fileName: string, label: string, reason: string): ParsedFile {
  return { fileName, format: "unsupported", label, sources: [], unsupported: reason };
}

function parseJsonFile(fileName: string, text: string): ParsedFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return {
      fileName,
      format: "unsupported",
      label: "JSON",
      sources: [],
      error: "This file is not valid JSON. Re-export it, or import the plain text instead.",
    };
  }

  const exportedNote = asRecord(asRecord(parsed)?.note);
  if (exportedNote) {
    const content = typeof exportedNote.content === "string" ? exportedNote.content : "";
    if (content.trim()) {
      return {
        fileName,
        format: "note",
        label: "NTS note export",
        sources: [
          documentSource(
            fileName,
            content,
            "json",
            typeof exportedNote.title === "string" ? exportedNote.title : undefined,
          ),
        ],
      };
    }
  }

  const exported = draftsFromExport(parsed);
  if (exported && exported.drafts.length) {
    return {
      fileName,
      format: exported.provider === "ChatGPT" ? "chatgpt" : "claude",
      label: `${exported.provider} export`,
      sources: exported.drafts.map((draft) => conversationSource(draft, fileName)),
    };
  }

  const generic = genericConversation(parsed, fileName);
  if (generic) {
    return {
      fileName,
      format: "messages",
      label: "Message list",
      sources: [conversationSource(generic, fileName)],
    };
  }

  return {
    fileName,
    format: "unsupported",
    label: "JSON",
    sources: [],
    error:
      "No conversation, messages or note were found in this JSON. Import a Markdown/TXT file, a ChatGPT or Claude export, or paste the conversation.",
  };
}

/**
 * Parses one selected file. Binary formats are refused with a reason instead of
 * being stored as mojibake, and plain text becomes a single document source.
 */
export function parseImportedFile(input: { name: string; text: string }): ParsedFile {
  const fileName = input.name;
  const ext = extensionOf(fileName);
  const reason = BINARY_REASONS[ext];
  if (reason) return unsupported(fileName, ext.toUpperCase(), reason);
  if (input.text.includes("\u0000")) {
    return unsupported(
      fileName,
      ext ? ext.toUpperCase() : "Binary",
      "This file contains binary data, not text. Convert it to Markdown, TXT or CSV before importing.",
    );
  }
  if (ext === "json") return parseJsonFile(fileName, input.text);

  if (!input.text.trim()) {
    return {
      fileName,
      format: "document",
      label: ext ? `${ext.toUpperCase()} document` : "Text document",
      sources: [],
      error: "The file is empty.",
    };
  }

  return {
    fileName,
    format: "document",
    label: ext ? `${ext.toUpperCase()} document` : "Text document",
    sources: [documentSource(fileName, input.text, ext || undefined)],
  };
}
