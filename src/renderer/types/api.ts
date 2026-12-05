import { Note, Folder, ProgressData } from "./models";
import type {
  AiChatPayload,
  AiEmbedItem,
  AiEmbedResult,
  AiKeyStatus,
  AiResult,
  AiTestResult,
  OllamaPullProgress,
  OllamaPullResult,
} from "../second-brain/ai";
import type { AiProviderId } from "../second-brain/types";

export interface WindowAPI {
  isDev: boolean;
  // Auth
  setAuthToken: (token: string) => void;
  getAuthToken: () => string | null;
  openOAuth: (url: string) => Promise<void>;
  getOAuthToken: () => Promise<string | null>;
  clearAuthToken: () => string | null;

  // Knowledge workspace, encrypted by the main process
  loadKnowledgeStore: (accountKey: string) => Promise<{
    ok: boolean;
    found?: boolean;
    data?: string;
    bytes?: number;
    error?: string;
  }>;
  saveKnowledgeStore: (
    accountKey: string,
    data: string,
  ) => Promise<{ ok: boolean; bytes: number; error?: string }>;
  clearKnowledgeStore: (accountKey: string) => Promise<{ ok: boolean; error?: string }>;

  // AI providers, mediated by the main process
  aiKeysStatus: (accountKey: string) => Promise<AiKeyStatus>;
  aiSaveSettings: (accountKey: string, settings: unknown) => Promise<{ ok: boolean; error?: string }>;
  aiSetKey: (accountKey: string, provider: "gemini" | "openrouter", key: string) => Promise<AiKeyStatus>;
  aiClearKey: (accountKey: string, provider: "gemini" | "openrouter") => Promise<AiKeyStatus>;
  aiTest: (accountKey: string, provider: AiProviderId, settings: unknown) => Promise<AiTestResult>;
  aiListModels: (accountKey: string, provider: AiProviderId, settings: unknown) => Promise<AiTestResult>;
  aiOllamaPull: (
    accountKey: string,
    settings: unknown,
    model: string,
    requestId: string,
  ) => Promise<OllamaPullResult>;
  aiOllamaPullCancel: (accountKey: string, requestId: string) => Promise<{ ok: boolean; error?: string }>;
  onOllamaPullProgress: (callback: (progress: OllamaPullProgress) => void) => () => void;
  aiChat: (payload: AiChatPayload) => Promise<AiResult>;
  aiEmbed: (payload: {
    accountKey: string;
    requestId: string;
    settings: unknown;
    items: AiEmbedItem[];
  }) => Promise<AiEmbedResult>;
  aiCancel: (accountKey: string, requestId: string) => Promise<{ ok: boolean; error?: string }>;
  aiUsage: (accountKey: string) => Promise<{ ok: boolean; events?: unknown[]; days?: Record<string, unknown>; error?: string }>;

  //cache
  getCachedData: () => { notes: Note[]; folders: Folder[] } | null;
  setCachedData: (data: { notes: Note[]; folders: Folder[] }) => void;
  saveNoteLocally: (note: Note) => boolean;
  onOfflineDataChanged: (callback: (data: { notes: Note[]; folders: Folder[] }) => void) => () => void;
  clearCachedData: () => void;

  // Acciones de ventana
  createNoteDashboard: () => Promise<Note>;
  getAllData: () => Promise<{ notes: Note[]; folders: Folder[] }>;
  getSyncStatus: () => { pending: number; lastError: string | null };
  retryPendingSync: () => Promise<{ synced: number; pending: number; blocked?: boolean }>;

  // Control de ventana
  minimizeWindow: () => void;
  closeWindow: () => void;

  // Operaciones de notas
  updateNote: (note: Note) => Promise<Note & { pendingSync?: boolean }>;
  deleteNote: (id: number) => Promise<void>;
  deleteNotePermanently: (id: number) => Promise<void>;
  restoreNote: (id: number) => Promise<void>;
  getNoteContent: (noteId: number) => Promise<string>;
  saveAsset: (data: {
    fileBuffer: ArrayBuffer;
    fileName: string;
    noteId: number;
  }) => Promise<string>;
  cleanUnusedAssets: (data: {
    noteId: number;
    referencedImages: string[];
  }) => Promise<void>;
  getDataPath: () => Promise<string>;
  getDrawingData: (noteId: number) => Promise<string | undefined>;

  // Import/Export
  exportNote: (
    noteId: number,
    format: string,
  ) => Promise<{ success: boolean; path?: string; error?: string; code?: string }>;
  importNote: () => Promise<{
    success: boolean;
    note?: Note;
    notes?: Note[];
    error?: string;
    code?: string;
  }>;
  exportAllNotes: () => Promise<{ success: boolean; path?: string; error?: string; code?: string }>;
  onExportImportProgress: (callback: (data: ProgressData) => void) => () => void;

  // Backlinks
  getBacklinks: (noteName: string) => Promise<
    {
      id: number;
      name: string;
      preview: string;
    }[]
  >;

  // Operaciones de carpetas
  createFolder: (folderData: Partial<Folder>) => Promise<Folder>;
  updateFolder: (folder: Folder) => Promise<Folder>;
  deleteFolder: (id: number) => Promise<void>;

  // Callbacks
  onNoteData: (callback: (data: Note) => void) => () => void;
  onPaymentEvent: (
    callback: (data: { status: "success" | "cancel"; sessionId?: string }) => void,
  ) => () => void;

  // Utilidades de ventana
  getWindowPosition: () => Promise<[number, number]>;
  getWindowSize: () => Promise<[number, number]>;
  // Note external window
  openNoteWindow: (noteId: number, x: number, y: number) => Promise<void>;
  sendNoteChange: (note: Note) => void;
  onExternalNoteChanged: (callback: (note: Note) => void) => () => void;
  onNoteWindowClosed: (callback: (noteId: number) => void) => () => void;
  onDashboardNoteChanged: (callback: (note: Note) => void) => () => void;
  onNoteWindowInit: (
    callback: (data: { note: Note; folders: Folder[] }) => void,
  ) => () => void;
  getNoteWindowData: (
    noteId: number,
  ) => Promise<{ note: Note; folders: Folder[] }>;
  // Auto-Update
  checkForUpdates: () => Promise<any>;
  downloadUpdate: () => Promise<any>;
  quitAndInstall: () => void;
  onUpdateAvailable: (callback: (info: any) => void) => () => void;
  onUpdateDownloaded: (callback: () => void) => () => void;
  // onInitialData: (
  //   callback: (data: { notes: Note[]; folders: Folder[] }) => void
  // ) => () => void;

  // utils
  openExternal: (url: string) => Promise<void>;
}

declare global {
  interface Window {
    api: WindowAPI;
  }
}
