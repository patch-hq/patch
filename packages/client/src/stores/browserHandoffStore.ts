// Each chat's agent-browser live view and hand-off, as the host last reported them
// (`patch.browser_view.frame`, `.status`, `.form` and `patch.browser_handoff.state`). The host
// owns all of it; this only mirrors it. How a surface shows it (preview, card, open) is the
// surface's own and lives in its own store.

import { create } from 'zustand';
import type {
  PatchBrowserHandoffStateEvent,
  PatchBrowserViewFormEvent,
  PatchBrowserViewFrameEvent,
  PatchBrowserViewStatusEvent,
} from '@patch/wire';

export type BrowserFrame = Pick<
  PatchBrowserViewFrameEvent,
  | 'tabId'
  | 'data'
  | 'width'
  | 'height'
  | 'url'
  | 'title'
  | 'inputVersion'
  | 'canGoBack'
  | 'canGoForward'
>;
export type BrowserHandoff = Pick<
  PatchBrowserHandoffStateEvent,
  'handoffId' | 'tabId' | 'reason' | 'startedAt'
>;
/** What the host last said this chat's browser is doing: running an action, and which tabs it has open. */
export type BrowserStatus = Pick<
  PatchBrowserViewStatusEvent,
  'active' | 'action' | 'tabs' | 'since'
>;
/** The sign-in form on the tab the agent handed over. */
export type BrowserForm = Pick<PatchBrowserViewFormEvent, 'tabId' | 'formId' | 'site' | 'fields'>;

type PerChat<T> = Record<string, T | undefined>;

interface BrowserHandoffStoreState {
  status: PerChat<BrowserStatus>;
  frames: PerChat<BrowserFrame>;
  /** A hand-off waiting on the user, per chat. */
  handoffs: PerChat<BrowserHandoff>;
  forms: PerChat<BrowserForm>;
  applyStatus(event: PatchBrowserViewStatusEvent): void;
  applyFrame(chatId: string, frame: BrowserFrame): void;
  applyState(event: PatchBrowserHandoffStateEvent): void;
  applyForm(event: PatchBrowserViewFormEvent): void;
  clearFrame(chatId: string): void;
  /** Forget everything shown for a chat's browser (the user dismissed it). */
  dismiss(chatId: string): void;
  reset(): void;
}

export const useBrowserHandoffStore = create<BrowserHandoffStoreState>((set) => ({
  status: {},
  frames: {},
  handoffs: {},
  forms: {},
  applyStatus: (e) =>
    set((s) => ({
      status: {
        ...s.status,
        [e.chatId]:
          e.tabs.length === 0 && !e.active
            ? undefined
            : {
                active: e.active,
                ...(e.action ? { action: e.action } : {}),
                tabs: e.tabs,
                ...(e.since !== undefined ? { since: e.since } : {}),
              },
      },
    })),
  applyFrame: (chatId, frame) => set((s) => ({ frames: { ...s.frames, [chatId]: frame } })),
  applyState: (e) =>
    set((s) => ({
      handoffs: {
        ...s.handoffs,
        [e.chatId]:
          e.status === 'waiting'
            ? { handoffId: e.handoffId, tabId: e.tabId, reason: e.reason, startedAt: e.startedAt }
            : undefined,
      },
      ...(e.status === 'waiting' ? {} : { forms: { ...s.forms, [e.chatId]: undefined } }),
    })),
  applyForm: (e) =>
    set((s) => ({
      forms: {
        ...s.forms,
        [e.chatId]:
          e.fields.length === 0
            ? undefined
            : { tabId: e.tabId, formId: e.formId, site: e.site, fields: e.fields },
      },
    })),
  clearFrame: (chatId) => set((s) => ({ frames: { ...s.frames, [chatId]: undefined } })),
  dismiss: (chatId) =>
    set((s) => ({
      status: { ...s.status, [chatId]: undefined },
      frames: { ...s.frames, [chatId]: undefined },
      handoffs: { ...s.handoffs, [chatId]: undefined },
      forms: { ...s.forms, [chatId]: undefined },
    })),
  reset: () => set({ frames: {}, handoffs: {}, status: {}, forms: {} }),
}));
