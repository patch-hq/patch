// UI store — banner errors + transient notices. The wire-decoder pushes
// schema errors here so the user sees something rather than a silent skip.

import { create } from 'zustand';
import {
  conditionCausing,
  errorDetailLine,
  failureStatus,
  type ErrorTitle,
  type ToastCondition,
} from '@patch/wire';
import { store } from '../lib/credential';
import type { ChatStateFilter } from '../lib/stateFilter';
import {
  DEFAULT_SIDEBAR_GROUPING,
  SIDEBAR_GROUPINGS,
  type SidebarGrouping,
} from '../lib/statusGroups';

// The Chats tab's view dropdown (spec/15 § Chats tab) drives both of these.
// Persisted in MMKV — the same store `batchStore`'s own `mode` already uses
// (apps/mobile/src/stores/batchStore.ts) — so picking Unread/Working/Waiting
// on you/Failed is a standing choice, remembered the same way Batch already is.
const ATTENTION_ONLY_KEY = 'patch.sidebar.attentionOnly';
const STATE_FILTER_KEY = 'patch.sidebar.stateFilter';
const STATE_FILTERS: readonly ChatStateFilter[] = ['all', 'failed', 'working', 'waiting', 'done'];

const GROUPING_KEY = 'patch.sidebar.grouping';

function loadGrouping(): SidebarGrouping {
  const raw = store().getString(GROUPING_KEY);
  // Missing or garbled is a first run, not a swallowed error.
  return SIDEBAR_GROUPINGS.some((o) => o.value === raw)
    ? (raw as SidebarGrouping)
    : DEFAULT_SIDEBAR_GROUPING;
}

function loadAttentionOnly(): boolean {
  return store().getBoolean(ATTENTION_ONLY_KEY) ?? false;
}

function loadStateFilter(): ChatStateFilter {
  const raw = store().getString(STATE_FILTER_KEY);
  // A missing or garbled value is a legitimate first run — not a swallowed
  // error — and falls back to 'all'.
  return STATE_FILTERS.includes(raw as ChatStateFilter) ? (raw as ChatStateFilter) : 'all';
}

/** What can ride with an error title: the raw message, or a named next step. */
export interface PushErrorOptions {
  /**
   * The original code or message, one line; the full text is the hover/long-press title.
   * Pass the failure itself rather than its message: its HTTP status says whether an
   * active condition caused it (`conditionCausing`).
   */
  detail?: string | Error | undefined;
  /** A named next step (e.g. Settings). */
  action?: { label: string; run: () => void } | undefined;
  /**
   * The ongoing condition this error reports (e.g. `serverTooOld`). Raised once while it lasts, even if
   * dismissed, and taken down by `endCondition` when it stops being true, so the toast never outlives it.
   * While it lasts, the failures it causes raise no toasts of their own, and those already up go.
   */
  condition?: ToastCondition | undefined;
}

export interface UiError {
  id: number;
  /** The toast's bold title: a few words. */
  message: string;
  at: number;
  /**
   * `error` stays until dismissed; `info` and `ok` leave by themselves after
   * `TOAST_TTL_MS`. `ok` has no × (spec/15 § Toasts).
   */
  level: 'error' | 'info' | 'ok';
  /** One line under the title. */
  detail?: string;
  /** A single named action: Undo after a snooze, the fix for a missing setup. */
  action?: { label: string; run: () => void };
  /** The condition this toast reports; `endCondition` removes it. */
  condition?: ToastCondition;
  /** The HTTP status of the failure it reports, if any: a condition raised later takes it down. */
  status?: number;
}

/** How long an info or ok toast stays up. Errors stay until dismissed. */
export const TOAST_TTL_MS = 4000;
/** Toasts shown at once; older ones wait behind. */
export const TOAST_STACK_MAX = 3;

interface UiState {
  errors: UiError[];
  /** Conditions raised through `pushError` and not yet ended. */
  conditions: ToastCondition[];
  /**
   * Connection diagnostics screen opened on demand from a banner's Diagnose
   * action (spec/12 § Connection diagnostics screen). The BLOCKING variant is
   * derived from presence state, not this flag.
   */
  diagnosticsOpen: boolean;
  /**
   * The user has closed the BLOCKING diagnostics takeover (spec/12 §
   * Connection diagnostics screen). Latched for the session so a phone that
   * has still never connected does not have the window taken back off the user
   * on the next failed attempt; the banners' Diagnose action is how it returns.
   */
  diagnosticsBlockingClosed: boolean;
  /**
   * The Chats tab view dropdown's Unread option (spec/15 § Needs attention;
   * mirrors web's `uiStore.attentionOnly`). Off by default; persisted.
   */
  attentionOnly: boolean;
  /**
   * The Chats tab view dropdown's Working/Waiting on you/Failed options
   * (mirrors web's `uiStore.stateFilter`). `'all'` — the default — filters
   * nothing. Persisted.
   */
  stateFilter: ChatStateFilter;
  /**
   * The chat whose task bar the ⋯ menu's "Add tasks" summoned (a chat with no
   * list shows no bar), or null. Cleared when that bar is collapsed empty.
   */
  taskAddChatId: string | null;
  setTaskAddChatId(chatId: string | null): void;
  /** The "What the agent received" sheet: the chat, and the record `seq` it was opened at (a goal row's ruling). */
  contextSheet: { chatId: string; seq?: number } | null;
  openContextSheet(target: { chatId: string; seq?: number } | null): void;
  /** An error toast: a title and an optional detail line. Stays until dismissed. */
  pushError(title: ErrorTitle, opts?: PushErrorOptions): void;
  /** A neutral, auto-dismissing toast. */
  pushNotice(msg: string, detail?: string): void;
  /** A done-and-fine toast: auto-dismissing, no ×. */
  pushOk(msg: string, detail?: string): void;
  /** A missing-setup notice with its one-step fix. */
  pushInvitation(msg: string, action?: { label: string; run: () => void }, detail?: string): void;
  /** The toast after a snooze: a title and Undo. */
  pushSnoozeToast(title: string, undo: () => void): void;
  dismissError(id: number): void;
  /** The condition is over: forget it and take its toast down. */
  endCondition(condition: ToastCondition): void;
  setDiagnosticsOpen(v: boolean): void;
  closeDiagnosticsBlocking(): void;
  setAttentionOnly(v: boolean): void;
  setStateFilter(v: ChatStateFilter): void;
  /** How the Chats tab groups its active chats: by project or by status (mirrors web's `uiStore.grouping`). */
  grouping: SidebarGrouping;
  setGrouping(v: SidebarGrouping): void;
}

let _id = 0;

export const useUiStore = create<UiState>((set, get) => ({
  errors: [],
  conditions: [],
  diagnosticsOpen: false,
  diagnosticsBlockingClosed: false,
  taskAddChatId: null,
  contextSheet: null,
  openContextSheet(target) {
    set({ contextSheet: target });
  },
  setTaskAddChatId(chatId) {
    set({ taskAddChatId: chatId });
  },
  attentionOnly: loadAttentionOnly(),
  stateFilter: loadStateFilter(),
  grouping: loadGrouping(),
  setAttentionOnly(v) {
    store().set(ATTENTION_ONLY_KEY, v);
    set({ attentionOnly: v });
  },
  setStateFilter(v) {
    store().set(STATE_FILTER_KEY, v);
    set({ stateFilter: v });
  },
  setGrouping(v) {
    store().set(GROUPING_KEY, v);
    set({ grouping: v });
  },
  pushError(errorTitle, opts) {
    const msg = errorTitle.text;
    const detail = errorDetailLine(
      opts?.detail instanceof Error ? opts.detail.message : opts?.detail,
    );
    const status = failureStatus(opts?.detail);
    const condition = opts?.condition;
    const cause = conditionCausing(get().conditions, status);
    if (cause !== null) {
      // Part of a condition already on screen: its toast says why.
      console.warn(`[ui] ${msg} (${detail ?? ''}) belongs to ${cause}`);
      return;
    }
    let errors = get().errors;
    if (condition !== undefined) {
      if (get().conditions.includes(condition)) return;
      const conditions = [...get().conditions, condition];
      set({ conditions });
      // Failures it caused before it was known are its, too.
      errors = errors.filter((e) => conditionCausing([condition], e.status) === null);
    }
    // The same error again (a flapping reconnect) is one toast, not a stack of them.
    if (
      errors.some((e) => e.level === 'error' && e.message === msg && (e.detail ?? null) === detail)
    ) {
      set({ errors });
      return;
    }
    set({
      errors: [
        ...errors,
        {
          id: ++_id,
          message: msg,
          at: Date.now(),
          level: 'error',
          ...(detail ? { detail } : {}),
          ...(opts?.action ? { action: opts.action } : {}),
          ...(condition !== undefined ? { condition } : {}),
          ...(status !== undefined ? { status } : {}),
        },
      ],
    });
  },
  pushNotice(msg, detail) {
    set({
      errors: [
        ...get().errors,
        { id: ++_id, message: msg, at: Date.now(), level: 'info', ...(detail ? { detail } : {}) },
      ],
    });
  },
  pushOk(msg, detail) {
    set({
      errors: [
        ...get().errors,
        { id: ++_id, message: msg, at: Date.now(), level: 'ok', ...(detail ? { detail } : {}) },
      ],
    });
  },
  pushInvitation(msg, action, detail) {
    if (get().errors.some((e) => e.level === 'info' && e.message === msg)) return;
    set({
      errors: [
        ...get().errors,
        {
          id: ++_id,
          message: msg,
          at: Date.now(),
          level: 'info',
          ...(detail ? { detail } : {}),
          ...(action ? { action } : {}),
        },
      ],
    });
  },
  pushSnoozeToast(title, undo) {
    set({
      errors: [
        ...get().errors,
        {
          id: ++_id,
          message: title,
          at: Date.now(),
          level: 'info',
          action: { label: 'Undo', run: undo },
        },
      ],
    });
  },
  dismissError(id) {
    set({ errors: get().errors.filter((e) => e.id !== id) });
  },
  endCondition(condition) {
    if (!get().conditions.includes(condition)) return;
    set({
      conditions: get().conditions.filter((c) => c !== condition),
      errors: get().errors.filter((e) => e.condition !== condition),
    });
  },
  setDiagnosticsOpen(v) {
    set({ diagnosticsOpen: v });
  },
  closeDiagnosticsBlocking() {
    set({ diagnosticsBlockingClosed: true });
  },
}));
