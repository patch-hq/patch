// uiStore — UI state that doesn't naturally fit chat/voice/presence.
//
// - Sidebar sections (Channels, Archived) collapse state. Defaults per spec/14.
// - Search query for the AI-archived search.
// - Sidebar / editor column widths (resizable per spec).
// - Toast / error-banner queue. Per portfolio CLAUDE.md "no fallbacks":
//   failed REST calls surface in the banner queue rather than vanishing.

import { create } from 'zustand';
import {
  CHAT_SEARCH_DEFAULT_EXCLUDE,
  conditionCausing,
  errorDetailLine,
  failureStatus,
  type ToastCondition,
  type ChatSearchFilter,
  type ErrorTitle,
  DEFAULT_JOB_SORT,
  type JobSort,
} from '@patch/wire';
import { CHAT_SORTS, DEFAULT_CHAT_SORT, type ChatSort, type GroupSort } from '../lib/chatGroups.js';
import {
  CHAT_STATE_FILTERS,
  DEFAULT_SIDEBAR_GROUPING,
  SIDEBAR_GROUPINGS,
  type SidebarGrouping,
  type SnoozeTarget,
  type ChatStateFilter,
} from '@patch/client';
import { NO_JOB_FILTER, type JobFilter } from '../lib/jobFilter.js';
import {
  loadOverrides,
  saveOverrides,
  type ActionId,
  type Chord,
  type Overrides,
} from '../lib/keymap.js';
import { loadDictateChord, saveDictateChord, type DictateChord } from '../lib/dictateChord.js';

// Column widths persist per-user across reloads (spec/14 ## Layout: "State
// persists per-user"). localStorage is the surface-local store. NO FALLBACK
// that hides a corrupt value — a bad parse just falls back to the default
// width, which is a legitimate first-run state, not a silenced error.
const SIDEBAR_W_KEY = 'patch.layout.sidebarWidth';
// spec/14 § Side threads panel — docks on the right like the file browser
// page, resizable on the same drag-resizable-divider convention.
const THREADS_PANEL_W_KEY = 'patch.layout.threadsPanelWidth';
const DEFAULT_THREADS_PANEL_W = 420;
// The Tools panel's column, same convention (spec/14 § Layout).
const TOOLS_PANEL_W_KEY = 'patch.layout.toolsPanelWidth';
const DEFAULT_TOOLS_PANEL_W = 320;
const DEFAULT_SIDEBAR_W = 280;
// Mini sidebar: a rail of status dots. Dragging the sidebar narrower than this
// (it can't go below 200 as a full sidebar) switches to it; dragging back out
// restores the full sidebar at the width it last had.
const SIDEBAR_MINI_KEY = 'patch.layout.sidebarMini';
export const SIDEBAR_MINI_BELOW = 140;
export const SIDEBAR_MINI_WIDTH = 52;

// Projects the user has collapsed in the sidebar's Folders list (spec/14
// § Sidebar §4). Keyed on the folder's FULL PATH — two projects can share a
// basename, and collapsing one must not fold the other. Same shape and same
// no-fallback rule as the forgotten folders above.
const COLLAPSED_FOLDERS_KEY = 'patch.sidebar.collapsedFolders';

function loadCollapsedFolders(): string[] {
  /* v8 ignore next -- jsdom always defines localStorage; this SSR guard can't be hit under vitest+jsdom. */
  if (typeof localStorage === 'undefined') return [];
  const raw = localStorage.getItem(COLLAPSED_FOLDERS_KEY);
  if (raw === null) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((f): f is string => typeof f === 'string') : [];
  } catch {
    return [];
  }
}

function persistCollapsedFolders(folders: string[]): void {
  /* v8 ignore next -- jsdom always defines localStorage; this SSR guard can't be hit under vitest+jsdom. */
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem(COLLAPSED_FOLDERS_KEY, JSON.stringify(folders));
}

// The sidebar's single view dropdown (spec/14 § Sidebar §1b) drives both of
// these. Persisted — picking Unread/Working/Waiting on you/Failed is a
// standing choice about what the sidebar shows, the same as Batch's own
// `patch.batch.mode` (stores/batchStore.ts) already is; a reload reopening on
// a silently-cleared filter read as the app forgetting what was asked for.
const ATTENTION_ONLY_KEY = 'patch.sidebar.attentionOnly';
const STATE_FILTER_KEY = 'patch.sidebar.stateFilter';

function loadStateFilter(): ChatStateFilter {
  /* v8 ignore next -- jsdom always defines localStorage; this SSR guard can't be hit under vitest+jsdom. */
  if (typeof localStorage === 'undefined') return 'all';
  const raw = localStorage.getItem(STATE_FILTER_KEY);
  // A missing or garbled value is a legitimate first run — not a swallowed
  // error — and falls back to 'all', same as every other no-fallback loader
  // in this file.
  return CHAT_STATE_FILTERS.includes(raw as ChatStateFilter) ? (raw as ChatStateFilter) : 'all';
}

// Sidebar ordering (spec/14 § Sidebar ordering): how chats order within a
// project and how projects order. Persisted — a standing choice, and a reload
// reopening on a different order read as the list flipping around.
const CHAT_SORT_KEY = 'patch.sidebar.chatSort';
const GROUP_SORT_KEY = 'patch.sidebar.groupSort';
const MANUAL_ORDER_KEY = 'patch.sidebar.manualOrder';
const FOLDER_ORDER_KEY = 'patch.sidebar.folderOrder';

function loadManualOrder(key: string = MANUAL_ORDER_KEY): string[] {
  /* v8 ignore next -- jsdom always defines localStorage. */
  if (typeof localStorage === 'undefined') return [];
  const raw = localStorage.getItem(key);
  if (raw === null) return [];
  const v: unknown = JSON.parse(raw);
  if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) {
    throw new Error(`${key} is not a string array`);
  }
  return v as string[];
}

/** `dragId` moves to just before `beforeId` among `siblings` (the ids as drawn, top to bottom). */
export function reorderManual(
  order: readonly string[],
  siblings: readonly string[],
  dragId: string,
  beforeId: string,
): string[] {
  const moved = siblings.filter((id) => id !== dragId);
  const at = moved.indexOf(beforeId);
  if (at < 0) throw new Error(`reorderManual: ${beforeId} is not among the siblings`);
  moved.splice(at, 0, dragId);
  const placed = new Set(moved);
  return [...moved, ...order.filter((id) => !placed.has(id))];
}

function loadChatSort(key: string): ChatSort {
  /* v8 ignore next -- jsdom always defines localStorage; this SSR guard can't be hit under vitest+jsdom. */
  if (typeof localStorage === 'undefined') return DEFAULT_CHAT_SORT;
  const raw = localStorage.getItem(key);
  // Missing or garbled is a first run, not a swallowed error.
  return CHAT_SORTS.some((o) => o.value === raw) ? (raw as ChatSort) : DEFAULT_CHAT_SORT;
}

const GROUPING_KEY = 'patch.sidebar.grouping';

function loadGrouping(): SidebarGrouping {
  /* v8 ignore next -- jsdom always defines localStorage; this SSR guard can't be hit under vitest+jsdom. */
  if (typeof localStorage === 'undefined') return DEFAULT_SIDEBAR_GROUPING;
  const raw = localStorage.getItem(GROUPING_KEY);
  // Missing or garbled is a first run, not a swallowed error.
  return SIDEBAR_GROUPINGS.some((o) => o.value === raw)
    ? (raw as SidebarGrouping)
    : DEFAULT_SIDEBAR_GROUPING;
}

function loadGroupSort(): GroupSort {
  /* v8 ignore next -- jsdom always defines localStorage; this SSR guard can't be hit under vitest+jsdom. */
  if (typeof localStorage === 'undefined') return 'same-as-chats';
  const raw = localStorage.getItem(GROUP_SORT_KEY);
  if (raw === null || raw === 'same-as-chats') return 'same-as-chats';
  return CHAT_SORTS.some((o) => o.value === raw) ? (raw as ChatSort) : 'same-as-chats';
}

function persistSort(key: string, v: ChatSort | GroupSort): void {
  /* v8 ignore next -- jsdom always defines localStorage; this SSR guard can't be hit under vitest+jsdom. */
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem(key, v);
}

function persistStateFilter(v: ChatStateFilter): void {
  /* v8 ignore next -- jsdom always defines localStorage; this SSR guard can't be hit under vitest+jsdom. */
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem(STATE_FILTER_KEY, v);
}

// Whether the running list also lists the chat's ended items. A per-user display
// preference, not per-chat: keyed on chat id it would grow a list in localStorage that is never pruned.
const RUNNING_LIST_SHOW_ENDED_KEY = 'patch.chat.runningListShowEnded';

function loadWidth(key: string, fallback: number): number {
  /* v8 ignore next -- jsdom (the test environment) always defines `localStorage`; this SSR/non-DOM guard cannot be exercised under vitest+jsdom. */
  if (typeof localStorage === 'undefined') return fallback;
  const raw = localStorage.getItem(key);
  if (raw === null) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

function persistWidth(key: string, value: number): void {
  /* v8 ignore next -- jsdom (the test environment) always defines `localStorage`; this SSR/non-DOM guard cannot be exercised under vitest+jsdom. */
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem(key, String(value));
}

function loadBool(key: string): boolean {
  /* v8 ignore next -- jsdom always defines localStorage; this SSR guard can't be hit under vitest+jsdom. */
  if (typeof localStorage === 'undefined') return false;
  return localStorage.getItem(key) === 'true';
}

function persistBool(key: string, value: boolean): void {
  /* v8 ignore next -- jsdom always defines localStorage; this SSR guard can't be hit under vitest+jsdom. */
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem(key, String(value));
}

// spec/14 § New windows: a window opened via one of the explicit "open in new
// window" actions (lib/newWindow.ts) carries `?sidebar=hidden` and starts with
// its OWN sidebar collapsed — read once from the URL at boot (not persisted:
// a normal window/reload never carries the param, so it keeps defaulting to
// visible) rather than toggled after mount, which would show the sidebar for
// one frame before collapsing it.
function loadSidebarHiddenParam(): boolean {
  /* v8 ignore next -- jsdom always defines `window`; this SSR guard can't be hit under vitest+jsdom. */
  if (typeof window === 'undefined') return false;
  return new URLSearchParams(window.location.search).get('sidebar') === 'hidden';
}

/**
 * A pending confirmation shown in the app's own custom modal (spec/patch todo:
 * "Use a custom modal for delete + all other modals. Not Mac native.").
 * Replaces the OS-native `window.confirm()` so confirmations look like the rest
 * of the app on every surface (web / desktop / menu-bar).
 */
export interface ConfirmDialog {
  id: string;
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  /** Render the confirm button in the danger style (destructive actions). */
  danger: boolean;
}

/**
 * An in-app text prompt, replacing `window.prompt()`.
 *
 * Electron does not implement `window.prompt` — it THROWS
 * `prompt() is not supported.` So a Settings button that called it did nothing at
 * all in the desktop app: the exception escaped the click handler. (Verified with a
 * real Electron renderer, not assumed.)
 */
export interface PromptDialog {
  id: string;
  title: string;
  message: string;
  placeholder: string;
  initialValue: string;
  confirmLabel: string;
  cancelLabel: string;
}

/** Options a caller passes to `prompt()`. `message` is optional; none renders no paragraph. */
export interface PromptOptions {
  title?: string;
  message?: string;
  placeholder?: string;
  /** Text the field opens with (selected), e.g. the current name when renaming. */
  initialValue?: string;
  confirmLabel?: string;
  cancelLabel?: string;
}

/** Options a caller passes to `confirm()`. Only `message` is required. */
export interface ConfirmOptions {
  title?: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}

/** A named control on a toast — the label is the button's text. */
export interface ToastAction {
  label: string;
  run: () => void;
}

/** What can ride with an error title: the raw message, a Retry, or a named next step. */
export interface PushErrorOptions {
  /**
   * The original code or message, or why. Wrapped under the title (up to six lines); the full text is the hover title.
   * Pass the failure itself rather than its message: its HTTP status says whether an
   * active condition caused it (`conditionCausing`).
   */
  detail?: string | Error | undefined;
  /**
   * The ongoing condition this error reports (e.g. `serverTooOld`). Raised once while it lasts, even if
   * dismissed, and taken down by `endCondition`. While it lasts, the failures it causes raise no toasts
   * of their own, and those already up go.
   */
  condition?: ToastCondition | undefined;
  /** Re-run the failed thing: drawn as the toast's action, labelled Retry. */
  retry?: (() => void) | undefined;
  /** A named next step (e.g. Settings). Wins over `retry`. */
  action?: ToastAction | undefined;
}

export interface ErrorToast {
  id: string;
  /** The toast's bold title: a few words. */
  message: string;
  /**
   * `error` persists until dismissed; `info` and `ok` leave on their own after
   * `TOAST_TTL_MS` (in @patch/client), paused while hovered (spec/14 § Toasts). `ok` has no ×.
   */
  level: 'error' | 'info' | 'ok';
  /** Re-run the failed thing: drawn as the toast's action, labelled Retry. */
  retry: (() => void) | null;
  /**
   * An optional named action. A notice that reports something happening
   * SOMEWHERE ELSE (the batch landing while you sit in a chat) is otherwise a
   * dead end: it takes the person there. Distinct from `retry`, which re-runs
   * the failed thing rather than navigating to it. A toast shows one action;
   * this wins over `retry`.
   */
  action: ToastAction | null;
  /** One line under the title: what went wrong, or the original code/message. */
  detail: string | null;
  /** ms timestamp. */
  at: number;
  /** The condition this toast reports; `endCondition` removes it. */
  condition?: ToastCondition;
  /** The HTTP status of the failure it reports, if any: a condition raised later takes it down. */
  status?: number;
}

/** The goal editor opened on a chat; `text` pre-fills a new goal, `onConfirmed` runs once it is set. */
export interface GoalEditorTarget {
  chatId: string;
  text?: string;
  onConfirmed?: () => void;
}

interface UiState {
  /** The open goal editor, or `null`. Held here so it outlives the menu that opened it. */
  goalEditor: GoalEditorTarget | null;
  openGoalEditor(target: GoalEditorTarget): void;
  closeGoalEditor(): void;
  /** The open Snooze sheet, or `null`. Held here so it outlives the menu that opened it. */
  snoozeSheet: SnoozeTarget | null;
  openSnoozeSheet(target: SnoozeTarget): void;
  closeSnoozeSheet(): void;
  /**
   * Jobs view's expired one-off section expanded? Collapsed by default
   * (spec/14 § Jobs view) — retired jobs are kept for their history and would
   * otherwise crowd out the jobs that still run.
   */
  expiredJobsOpen: boolean;
  /**
   * Jobs view's archived section expanded? Collapsed by default (spec/14
   * § Jobs view) — an archived job is one the user has put away, and the
   * count on the header is the whole answer to "anything in there?".
   */
  archivedJobsOpen: boolean;
  /**
   * How the Jobs view orders each section (spec/14 § Jobs view). Held for the
   * session like the two fold states above, so leaving the page and coming
   * back does not put the list back the way it was.
   */
  jobsSort: JobSort;
  /**
   * How the Jobs view narrows the list on status and trigger type (spec/14
   * § Jobs view). Session state for the same reason as `jobsSort`.
   */
  jobsFilter: JobFilter;
  /**
   * The sidebar view dropdown's Unread option (spec/14 § Sidebar §1b, §
   * Chat lifecycle → Needs attention toggle). When on, the sidebar filters
   * the active chat list to only chats needing attention — `done` (finished,
   * unread) or `permission` (paused, needs yes/no) — hiding `working` (still
   * going) and `read` (already seen) chats along with the other-chats
   * sections. Off by default; persisted across reloads.
   */
  attentionOnly: boolean;
  /**
   * The sidebar view dropdown's Working/Waiting on you/Failed options
   * (spec/14 § Sidebar §1b). `'all'` — the default — filters nothing.
   *
   * Separate from `attentionOnly`, which is a curated queue of several states;
   * this answers "show me only what failed" (or only what is working), which is
   * the question there was no way to ask while a failed chat looked finished.
   * Persisted across reloads, same as `attentionOnly` and batch mode
   * (`stores/batchStore.ts`'s `mode`) — the dropdown is one choice, so all
   * three pieces it drives are remembered the same way.
   */
  stateFilter: ChatStateFilter;
  /** Order of chats within a project (spec/14 § Sidebar ordering). */
  chatSort: ChatSort;
  /** Order of the projects themselves. */
  groupSort: GroupSort;
  /** Whether the sidebar groups chats under projects or under status headings. */
  grouping: SidebarGrouping;
  sidebarCollapsed: boolean;
  /** Zen mode: one chat, full screen, nothing else. Never persisted — a reload leaves it. */
  zenMode: boolean;
  /** Sidebar drawn as a rail of status dots (spec/14 § Mini sidebar). */
  sidebarMini: boolean;
  setSidebarMini(v: boolean): void;
  cheatSheetOpen: boolean;
  /** The "Getting started" guide modal. */
  guideOpen: boolean;
  /**
   * Connection diagnostics screen opened on demand from a banner's Diagnose
   * action (spec/12 § Connection diagnostics screen). The BLOCKING variant is
   * derived from presence state, not this flag.
   */
  diagnosticsOpen: boolean;
  /**
   * The user has closed the BLOCKING diagnostics takeover (spec/12 §
   * Connection diagnostics screen). Latched for the session so a surface that
   * has still never connected does not have the window taken back off the user
   * on the next failed attempt; the banners' Diagnose action is how it returns.
   */
  diagnosticsBlockingClosed: boolean;
  /**
   * The sidebar's global chat search query (components/search), as
   * typed — untrimmed. Search is on while the trimmed text is at least
   * `CHAT_SEARCH_MIN_QUERY` long; then the chat list shows server results.
   * Held here, not in the field, so it survives opening a result.
   */
  searchQuery: string;
  /** The sidebar's search field is shown in place of the New chat row. */
  searchOpen: boolean;
  /** Filter groups the search leaves out. Not persisted: every search starts from the default. */
  searchExclude: readonly ChatSearchFilter[];
  sidebarWidth: number;
  /** spec/14 § Side threads panel — resizable right-docked column width (px). */
  threadsPanelWidth: number;
  /** spec/14 § Layout — resizable Tools panel column width (px). */
  toolsPanelWidth: number;
  /** Double-click on the Tools divider: back to the default width. */
  resetToolsPanelWidth(): void;
  /** The dictate shortcut on this host (lib/dictateChord.ts). */
  dictateChord: DictateChord;
  /** Per-host shortcut overrides (lib/keymap.ts); absent = the default. */
  shortcutOverrides: Overrides;
  /** Rebind one action; `null` puts it back to its default. */
  setShortcutChord: (id: ActionId, chord: Chord | null) => void;
  /** Running list also listing ended items? */
  runningListShowEnded: boolean;
  /**
   * patch/todo.md — "Show the tools in the chat … allow the user to turn them on
   * and off". The chatId whose Tools panel is open (a modal listing every tool,
   * what it does, its definition, and an on/off switch), or null when closed.
   */
  toolsPanelChatId: string | null;
  /** The "What the agent received" column: the chat, and the record `seq` it was opened at (a goal row's ruling). */
  contextPanel: { chatId: string; seq?: number } | null;
  /**
   * The chat whose task bar was summoned from the ⋯ menu's "Add tasks" (a chat
   * with no list shows no bar), or null. The bar opens its add row for it and
   * clears this when collapsed.
   */
  taskAddChatId: string | null;
  errors: ErrorToast[];
  /** Conditions raised through `pushError` and not yet ended. */
  conditions: ToastCondition[];
  /** The condition is over: forget it and take its toast down. */
  endCondition(condition: ToastCondition): void;
  /**
   * The confirmation currently shown in the custom modal, or null when none is
   * open. Set by `confirm()`, cleared by `resolveConfirm()`.
   */
  confirmDialog: ConfirmDialog | null;
  promptDialog: PromptDialog | null;
  /** Projects collapsed in the sidebar's Folders list, by full path (§4). */
  collapsedFolders: string[];
  setExpiredJobsOpen(v: boolean): void;
  setArchivedJobsOpen(v: boolean): void;
  setJobsSort(v: JobSort): void;
  setJobsFilter(v: JobFilter): void;
  /** Toggle the "needs attention" filter mode. */
  setAttentionOnly(v: boolean): void;
  setStateFilter(v: ChatStateFilter): void;
  setChatSort(v: ChatSort): void;
  manualOrder: string[];
  folderOrder: string[];
  moveChatManual(siblings: string[], dragId: string, beforeId: string): void;
  moveFolderManual(siblings: string[], dragKey: string, beforeKey: string): void;
  setGrouping(v: SidebarGrouping): void;
  setGroupSort(v: GroupSort): void;
  /** Fold a project's rows away in the sidebar, or unfold them again. */
  toggleFolderCollapsed(folder: string): void;
  setSidebarCollapsed(v: boolean): void;
  setZenMode(v: boolean): void;
  setCheatSheetOpen(v: boolean): void;
  setGuideOpen(v: boolean): void;
  setDiagnosticsOpen(v: boolean): void;
  closeDiagnosticsBlocking(): void;
  setSearchQuery(q: string): void;
  openSearch(): void;
  /** Hides the field and clears what was typed. */
  closeSearch(): void;
  toggleSearchExclude(filter: ChatSearchFilter): void;
  setSidebarWidth(w: number): void;
  /** Double-click on the sidebar divider: back to the default width. */
  resetSidebarWidth(): void;
  setThreadsPanelWidth(w: number): void;
  setToolsPanelWidth(w: number): void;
  /** Rebind the dictate shortcut (persisted per host). */
  setDictateChord(chord: DictateChord): void;
  setRunningListShowEnded(v: boolean): void;
  /** Open the Tools panel for a chat (pass null to close). */
  setToolsPanelChatId(chatId: string | null): void;
  openContextPanel(target: { chatId: string; seq?: number } | null): void;
  setTaskAddChatId(chatId: string | null): void;
  /**
   * Open the custom confirm modal and resolve to the user's choice (true =
   * confirmed, false = cancelled/dismissed). Replaces `window.confirm()`.
   * Only one confirm can be open at a time — opening a new one auto-cancels
   * (resolves false) any still-pending prior confirm.
   */
  confirm(opts: ConfirmOptions): Promise<boolean>;
  /** Answer the open confirm modal and close it. No-op when none is open. */
  resolveConfirm(result: boolean): void;
  /**
   * Ask for a line of text. Resolves to the entered string, or null when
   * cancelled — same contract as `window.prompt`, so call sites read the same.
   */
  prompt(opts: PromptOptions): Promise<string | null>;
  resolvePrompt(value: string | null): void;
  /**
   * `title` comes from the one copy module (`errorCopy` in @patch/wire); a call
   * site cannot build one. `detail` is one line under it — the original code or
   * message. Stays until dismissed.
   */
  pushError(title: ErrorTitle, opts?: PushErrorOptions): void;
  /** A neutral, auto-dismissing toast. `action` adds a single named button that
   *  takes the user to whatever the notice is about. */
  pushNotice(message: string, action?: ToastAction | undefined, detail?: string): void;
  /** A done-and-fine toast: auto-dismissing, no ×. */
  pushOk(message: string, detail?: string): void;
  dismissError(id: string): void;
  /** Clear every toast. */
  clearToasts(): void;
  /** Clear the info and ok toasts; an error stays until it is dismissed. */
  clearTransientToasts(): void;
}

// The pending `confirm()` promise resolver, held at module scope (a function
// isn't part of the serialisable store state). At most one confirm is open at a
// time; opening another cancels the previous one.
let pendingConfirmResolve: ((result: boolean) => void) | null = null;
let pendingPromptResolve: ((value: string | null) => void) | null = null;

export const useUiStore = create<UiState>((set, get) => ({
  expiredJobsOpen: false,
  archivedJobsOpen: false,
  jobsSort: DEFAULT_JOB_SORT,
  jobsFilter: NO_JOB_FILTER,
  attentionOnly: loadBool(ATTENTION_ONLY_KEY),
  stateFilter: loadStateFilter(),
  chatSort: loadChatSort(CHAT_SORT_KEY),
  manualOrder: loadManualOrder(),
  folderOrder: loadManualOrder(FOLDER_ORDER_KEY),
  groupSort: loadGroupSort(),
  grouping: loadGrouping(),
  collapsedFolders: loadCollapsedFolders(),
  sidebarCollapsed: loadSidebarHiddenParam(),
  zenMode: false,
  sidebarMini: loadBool(SIDEBAR_MINI_KEY),
  cheatSheetOpen: false,
  guideOpen: false,
  diagnosticsOpen: false,
  diagnosticsBlockingClosed: false,
  searchQuery: '',
  searchOpen: false,
  searchExclude: CHAT_SEARCH_DEFAULT_EXCLUDE,
  sidebarWidth: loadWidth(SIDEBAR_W_KEY, DEFAULT_SIDEBAR_W),
  threadsPanelWidth: loadWidth(THREADS_PANEL_W_KEY, DEFAULT_THREADS_PANEL_W),
  toolsPanelWidth: loadWidth(TOOLS_PANEL_W_KEY, DEFAULT_TOOLS_PANEL_W),
  dictateChord: loadDictateChord(),
  shortcutOverrides: loadOverrides(),
  setShortcutChord(id, chord) {
    const next = { ...get().shortcutOverrides };
    if (chord) next[id] = chord;
    else delete next[id];
    saveOverrides(next);
    set({ shortcutOverrides: next });
  },
  runningListShowEnded: loadBool(RUNNING_LIST_SHOW_ENDED_KEY),
  toolsPanelChatId: null,
  contextPanel: null,
  taskAddChatId: null,
  errors: [],
  conditions: [],
  endCondition(condition) {
    if (!get().conditions.includes(condition)) return;
    set({
      conditions: get().conditions.filter((c) => c !== condition),
      errors: get().errors.filter((e) => e.condition !== condition),
    });
  },
  confirmDialog: null,
  promptDialog: null,
  setExpiredJobsOpen(v) {
    set({ expiredJobsOpen: v });
  },
  setArchivedJobsOpen(v) {
    set({ archivedJobsOpen: v });
  },
  setJobsSort(v) {
    set({ jobsSort: v });
  },
  setJobsFilter(v) {
    set({ jobsFilter: v });
  },
  setAttentionOnly(v) {
    persistBool(ATTENTION_ONLY_KEY, v);
    set({ attentionOnly: v });
  },
  setChatSort(v) {
    persistSort(CHAT_SORT_KEY, v);
    set({ chatSort: v });
  },
  moveChatManual(siblings, dragId, beforeId) {
    const next = reorderManual(get().manualOrder, siblings, dragId, beforeId);
    localStorage.setItem(MANUAL_ORDER_KEY, JSON.stringify(next));
    set({ manualOrder: next });
  },
  moveFolderManual(siblings, dragKey, beforeKey) {
    const next = reorderManual(get().folderOrder, siblings, dragKey, beforeKey);
    localStorage.setItem(FOLDER_ORDER_KEY, JSON.stringify(next));
    set({ folderOrder: next });
  },
  setGrouping(v) {
    /* v8 ignore next -- jsdom always defines localStorage. */
    if (typeof localStorage !== 'undefined') localStorage.setItem(GROUPING_KEY, v);
    set({ grouping: v });
  },
  setGroupSort(v) {
    persistSort(GROUP_SORT_KEY, v);
    set({ groupSort: v });
  },
  setStateFilter(v) {
    persistStateFilter(v);
    set({ stateFilter: v });
  },
  toggleFolderCollapsed(folder) {
    const cur = get().collapsedFolders;
    const next = cur.includes(folder) ? cur.filter((f) => f !== folder) : [...cur, folder];
    persistCollapsedFolders(next);
    set({ collapsedFolders: next });
  },
  setSidebarCollapsed(v) {
    set({ sidebarCollapsed: v });
  },
  setZenMode(v) {
    set({ zenMode: v });
  },
  setCheatSheetOpen(v) {
    set({ cheatSheetOpen: v });
  },
  setGuideOpen(v) {
    set({ guideOpen: v });
  },
  setDiagnosticsOpen(v) {
    set({ diagnosticsOpen: v });
  },
  closeDiagnosticsBlocking() {
    set({ diagnosticsBlockingClosed: true });
  },
  setSearchQuery(q) {
    set({ searchQuery: q });
  },
  openSearch() {
    set({ searchOpen: true });
  },
  closeSearch() {
    set({ searchOpen: false, searchQuery: '', searchExclude: CHAT_SEARCH_DEFAULT_EXCLUDE });
  },
  toggleSearchExclude(filter) {
    set((s) => ({
      searchExclude: s.searchExclude.includes(filter)
        ? s.searchExclude.filter((f) => f !== filter)
        : [...s.searchExclude, filter],
    }));
  },
  setSidebarMini(v) {
    persistBool(SIDEBAR_MINI_KEY, v);
    set({ sidebarMini: v });
  },
  resetSidebarWidth() {
    persistBool(SIDEBAR_MINI_KEY, false);
    persistWidth(SIDEBAR_W_KEY, DEFAULT_SIDEBAR_W);
    set({ sidebarWidth: DEFAULT_SIDEBAR_W, sidebarMini: false });
  },
  setSidebarWidth(w) {
    if (w < SIDEBAR_MINI_BELOW) {
      persistBool(SIDEBAR_MINI_KEY, true);
      set({ sidebarMini: true });
      return;
    }
    persistBool(SIDEBAR_MINI_KEY, false);
    const clamped = Math.max(200, Math.min(600, w));
    persistWidth(SIDEBAR_W_KEY, clamped);
    set({ sidebarWidth: clamped, sidebarMini: false });
  },
  setThreadsPanelWidth(w) {
    // Same ceiling convention as the editor rail (§ Layout): floored at 360px, capped viewport-relative so
    // the chat stays usable beside it.
    /* v8 ignore next -- jsdom always defines `window`; this SSR guard cannot be exercised. */
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1600;
    const clamped = Math.max(360, Math.min(Math.max(600, vw - 320), w));
    persistWidth(THREADS_PANEL_W_KEY, clamped);
    set({ threadsPanelWidth: clamped });
  },
  setToolsPanelWidth(w) {
    // Floored at the old fixed width; capped viewport-relative so the chat
    // stays usable beside it.
    /* v8 ignore next -- jsdom always defines `window`; this SSR guard cannot be exercised. */
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1600;
    const clamped = Math.max(DEFAULT_TOOLS_PANEL_W, Math.min(Math.max(600, vw - 320), w));
    persistWidth(TOOLS_PANEL_W_KEY, clamped);
    set({ toolsPanelWidth: clamped });
  },
  resetToolsPanelWidth() {
    persistWidth(TOOLS_PANEL_W_KEY, DEFAULT_TOOLS_PANEL_W);
    set({ toolsPanelWidth: DEFAULT_TOOLS_PANEL_W });
  },
  setDictateChord(chord) {
    saveDictateChord(chord);
    set({ dictateChord: chord });
  },
  setRunningListShowEnded(v) {
    persistBool(RUNNING_LIST_SHOW_ENDED_KEY, v);
    set({ runningListShowEnded: v });
  },
  setToolsPanelChatId(chatId) {
    set({ toolsPanelChatId: chatId });
  },
  openContextPanel(target) {
    set({ contextPanel: target });
  },
  setTaskAddChatId(chatId) {
    set({ taskAddChatId: chatId });
  },
  confirm(opts) {
    // Only one confirm at a time: if one is still pending, cancel it (false)
    // before showing the new one, so no resolver is ever leaked.
    if (pendingConfirmResolve) {
      const prev = pendingConfirmResolve;
      pendingConfirmResolve = null;
      prev(false);
    }
    return new Promise<boolean>((resolve) => {
      pendingConfirmResolve = resolve;
      set({
        confirmDialog: {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          title: opts.title ?? 'Confirm',
          message: opts.message,
          confirmLabel: opts.confirmLabel ?? 'Confirm',
          cancelLabel: opts.cancelLabel ?? 'Cancel',
          danger: opts.danger ?? false,
        },
      });
    });
  },
  prompt(opts) {
    // One at a time, cancelling any pending one, mirroring confirm().
    if (pendingPromptResolve) {
      const prev = pendingPromptResolve;
      pendingPromptResolve = null;
      prev(null);
    }
    return new Promise<string | null>((resolve) => {
      pendingPromptResolve = resolve;
      set({
        promptDialog: {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          title: opts.title ?? 'Enter a value',
          message: opts.message ?? '',
          placeholder: opts.placeholder ?? '',
          initialValue: opts.initialValue ?? '',
          confirmLabel: opts.confirmLabel ?? 'OK',
          cancelLabel: opts.cancelLabel ?? 'Cancel',
        },
      });
    });
  },
  resolvePrompt(value) {
    const resolve = pendingPromptResolve;
    pendingPromptResolve = null;
    if (get().promptDialog !== null) set({ promptDialog: null });
    if (resolve) resolve(value);
  },
  resolveConfirm(result) {
    const resolve = pendingConfirmResolve;
    pendingConfirmResolve = null;
    if (get().confirmDialog !== null) set({ confirmDialog: null });
    if (resolve) resolve(result);
  },
  pushError(errorTitle, opts) {
    const message = errorTitle.text;
    const detail = errorDetailLine(
      opts?.detail instanceof Error ? opts.detail.message : opts?.detail,
    );
    const status = failureStatus(opts?.detail);
    const condition = opts?.condition;
    const cause = conditionCausing(get().conditions, status);
    if (cause !== null) {
      // Part of a condition already on screen: its toast says why.
      console.warn(`[ui] ${message} (${detail ?? ''}) belongs to ${cause}`);
      return;
    }
    let errors = get().errors;
    if (condition !== undefined) {
      if (get().conditions.includes(condition)) return;
      set({ conditions: [...get().conditions, condition] });
      // Failures it caused before it was known are its, too.
      errors = errors.filter((e) => conditionCausing([condition], e.status) === null);
    }
    // Dedupe identical errors: a flapping WS reconnect fires the same title
    // repeatedly. Two failures that share a title but carry DIFFERENT details
    // are two failures, so the detail is part of the identity.
    if (
      errors.some(
        (e) => e.level === 'error' && e.message === message && (e.detail ?? '') === (detail ?? ''),
      )
    ) {
      set({ errors });
      return;
    }
    set({
      errors: [
        ...errors,
        {
          id: toastId(),
          message,
          level: 'error',
          retry: opts?.retry ?? null,
          action: opts?.action ?? null,
          detail,
          at: Date.now(),
          ...(condition !== undefined ? { condition } : {}),
          ...(status !== undefined ? { status } : {}),
        },
      ],
    });
  },
  pushNotice(message, action, detail) {
    set({
      errors: [
        ...get().errors,
        {
          id: toastId(),
          message,
          level: 'info',
          retry: null,
          action: action ?? null,
          detail: detail ?? null,
          at: Date.now(),
        },
      ],
    });
  },
  pushOk(message, detail) {
    set({
      errors: [
        ...get().errors,
        {
          id: toastId(),
          message,
          level: 'ok',
          retry: null,
          action: null,
          detail: detail ?? null,
          at: Date.now(),
        },
      ],
    });
  },
  goalEditor: null,
  openGoalEditor(target) {
    set({ goalEditor: target });
  },
  closeGoalEditor() {
    set({ goalEditor: null });
  },
  snoozeSheet: null,
  openSnoozeSheet(target) {
    set({ snoozeSheet: target });
  },
  closeSnoozeSheet() {
    set({ snoozeSheet: null });
  },
  dismissError(id) {
    set({ errors: get().errors.filter((e) => e.id !== id) });
  },
  clearToasts() {
    set({ errors: [] });
  },
  clearTransientToasts() {
    const kept = get().errors.filter((e) => e.level === 'error');
    if (kept.length !== get().errors.length) set({ errors: kept });
  },
}));

function toastId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}
