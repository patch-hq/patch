// DEV-ONLY visual harness — see dev-harness.html.
//
// Mounts the REAL Sidebar + ChatRoute components against hydrated mock stores
// to verify spec/06 presentational policy in a real browser:
//   - Manager keeps its full composer.
// This file is never imported by the production entry (main.tsx); Vite only
// bundles it for dev-harness.html.

import './clientPlatform.js';
import { useSidebarStore } from './stores/sidebarStore.js';
import { startCallSwitchFollow } from './lib/callSwitchFollow.js';
import { StrictMode, useEffect } from 'react';
import { isLogged } from '@patch/wire/rows';
import type { JSX } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Sidebar } from './components/Sidebar.js';
import { MiniSidebar } from './components/MiniSidebar.js';
import { SidebarWindowRoute } from './routes/SidebarWindowRoute.js';
import { WelcomeRoute } from './routes/WelcomeRoute.js';
import { ConnectRoute } from './routes/ConnectRoute.js';
import { SidebarExpandButton } from './components/SidebarExpandButton.js';
import { useDiscardUnsentNewChats } from './lib/unsentNewChat.js';
import { SidebarBackdrop } from './components/SidebarBackdrop.js';
import { ColumnDivider } from './components/ColumnDivider.js';
import * as transcriptCache from './lib/transcriptCache.js';
import { ToolsPanel } from './components/ToolsPanel.js';
import { ContextPanel } from './components/ContextPanel.js';
import { SideThreadsPanel, SideThreadsReconciler } from './components/SideThreadsPanel.js';
import { useSideThreadsStore } from './stores/sideThreadsStore.js';
import { ConfirmModal } from './components/ConfirmModal.js';
import { SignInApprovalPrompt } from './components/SignInApprovalPrompt.js';
import { PromptModal } from './components/PromptModal.js';
import { ChoiceModal } from './components/ChoiceModal.js';
import { DevErrorOverlay } from './components/DevErrorOverlay.js';
import { SnoozeSheet } from './components/SnoozeSheet.js';
import { GoalEditorHost } from './components/goal/GoalEditorHost.js';
import { GOAL_ROWS, seedGoalChats, workingGoal } from './dev-harness-goals.js';
import { ErrorToasts } from './components/ErrorToasts.js';
import { FeatureSetupModal } from './components/FeatureSetupModal.js';
import { useAppTasksStore } from './stores/appTasksStore.js';
import { useFeatureSetupStore } from './stores/featureSetupStore.js';
import { startComponentTaskSync } from './lib/componentTasks.js';
import { startBackendTaskSync } from './lib/backendTasks.js';
import { TooltipHost } from './components/TooltipHost.js';
import { useDesktopNavigation } from './lib/desktopNavigation.js';
import { VoiceBar } from './components/VoiceBar.js';
import { DictationPopup } from './components/DictationPopup.js';
import { useDictationSessionStore } from './stores/dictationSessionStore.js';
import { VoiceNoteOverlay } from './components/VoiceNoteOverlay.js';
import { startVoiceNote, cancelVoiceNote } from './lib/voiceController.js';
import { warmCallSounds } from './lib/callSound.js';
import { UpdateBanner } from './components/UpdateBanner.js';
import { NeedsUpdateBanner } from './components/NeedsUpdateBanner.js';
import { OfflineLine } from './components/OfflineLine.js';
import {
  callCommands,
  chatPlatform,
  outbox,
  useChatStore,
  usePresenceStore,
  useBrowserHandoffStore,
  useRemotePositionStore,
  useTasksStore,
  useReportsStore,
  useNewChatDraftStore,
  useComposerDraftStore,
  type ChatEventEntry,
  type Connection,
  useBatchStore,
  useBatchView,
  usePreferencesStore,
  setHostModels,
  requirePreferences,
  useBatchWatcher,
  useSignInStore,
} from '@patch/client';
import { resumeOutbox } from './lib/outbox.js';
import { useUiStore, SIDEBAR_MINI_WIDTH } from './stores/uiStore.js';
import { ViewPositionSync } from './components/ViewPositionSync.js';
import { useBrowserViewStore } from './stores/browserViewStore.js';
import { useVoiceStore } from './stores/voiceStore.js';
import { standInAnswer } from '@patch/wire/call-stand-in';
import { __setAudioOpenerForTests } from './lib/callDriver.js';
import { callSurface } from './lib/callSurface.js';
import { decodeSurfaceClaims, saveCredential } from './lib/credential.js';
import { useMeetingStore } from './stores/meetingStore.js';
import { DEMO_SCRIPT } from './dev/meetingScript.js';
import { useServerMoveStore } from './stores/serverMoveStore.js';
import {
  EXPERIMENTAL_FEATURES,
  applyMeetingNotesOp,
  meetingElapsedMs,
  type MeetingState,
} from '@patch/wire';
import { useTerminalStore } from './stores/terminalStore.js';
import { isBarePath, persistOnChange } from './layout/boot.js';
import { loadLayout, saveLayout } from './layout/persist.js';
import { openPath, openRef, toggleRef } from './lib/open.js';
import { focusedChatId, focusedTab } from './model/select.js';
import { PaneTree } from './components/PaneTree.js';
import { useLayoutStore } from './stores/layoutStore.js';
import { setActiveWs } from './api/ws.js';
import { DEFAULT_SHARED_SETTINGS, type TaskArea, type TaskItem, type TaskOp } from '@patch/wire';
import type { WireEvent } from '@patch/wire';
import { runSearchChord } from './lib/searchTarget.js';
import { useZenMode } from './lib/zenMode.js';
import { useShortcuts, isChatViewPath, type ShortcutHandlers } from './lib/shortcuts.js';
import { composerHotkeyDown, composerHotkeyUp } from './lib/composerMic.js';
import { useLinkClick } from './lib/linkClick.js';
import { useResponsiveShell } from './lib/responsiveShell.js';
import { installChatQueryStub } from './dev-harness-chats.js';
import { announceChatsMoved } from './lib/chatsMoved.js';
import { useSectionCounts } from './lib/sectionCounts.js';
import { useDocumentTitleSync } from './lib/documentTitle.js';
import { installDevErrorQueue } from './lib/devErrorQueue.js';
import { initWindowChrome } from './lib/windowChrome.js';
import './index.css';

// Install the dev error queue collectors at harness boot — before any
// component renders so we capture errors from the very first render.
installDevErrorQueue();

// The real app renders the call sounds at start (main.tsx), and a call cue throws
// if that was never begun. A call seeded with `?voice=` starts its connecting
// loop while this module is still evaluating, so warming begins before anything
// is seeded (a cue asked for meanwhile waits for it).
const callSoundsWarmed = warmCallSounds().catch((e: unknown) =>
  console.error(`call sounds could not be warmed: ${String(e)}`),
);

// Mirrors main.tsx's spec/05 § Window chrome boot hook, so e2e can stub
// `window.patch.overlayTitleBar` and measure the REAL traffic-light inset and
// drag regions against the real CSS. Without the mirror the harness would only
// ever be told about a class it never applies.
initWindowChrome();

// Mirrors main.tsx's retry/refetch config — the default `retry: 3` with
// backoff made an e2e stub a real error only after ~30s (a stubbed failure
// never succeeds on retry, so it's pure wasted wall-clock, in the harness or
// in prod).
const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } },
});

// `chat_job_trigger` only carries `jobId` when IT is the chat being opened —
// every dev-harness page load hydrates this fixture, and any `jobId` here
// makes the store's Automations grouping (`Sidebar.tsx`) include it
// regardless of the chat actually on screen, which broke
// `automations-sidebar.spec.ts`'s "empty when no job has spawned a chat"
// case. Scoping it to `?chat=chat_job_trigger` keeps that spec's harness
// load (no `?chat=`) automations-free.
const openingJobTriggerFixture =
  new URLSearchParams(window.location.search).get('chat') === 'chat_job_trigger';

const openingUnloadedFixture =
  new URLSearchParams(window.location.search).get('chat') === 'chat_job_trigger_unloaded';

// `?recency=host` gives the new-chat screen's recently used models
// something to ignore: a job-spawned chat and the Manager thread, both NEWER
// than the one chat a person started (`chat_bus`), each on a model of its own
// (spec/14 § Sidebar §8). Scoped to the param for the same reason as
// `openingJobTriggerFixture` — a `jobId` fills the Automations group.
const hostRecencyFixture = new URLSearchParams(window.location.search).get('recency') === 'host';

/** The agents chat_status runs: id, label, and what the host says about each. */
const STATUS_AGENTS = [
  ['a-1', 'OpenNext review and repair', 'running'],
  ['a-2', 'Check PR 412 against the Unite rules', 'awaiting-permission'],
  ['a-3', 'Draft the release notes', 'paused'],
] as const;

// Hydrate the real chat store with the three special threads plus a regular
// chat, exactly as the host would emit them.
const surfaceShown = chatPlatform().isShown;
chatPlatform().isShown = () => true;
useChatStore.getState().hydrate([
  {
    chatId: 'thread_manager',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'manager',
    folder: '/home/tom/.patch/threads/manager',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: true,
    pinnedAt: 50,
    disabled: false,
    lastUpdated: hostRecencyFixture ? 90 : 3,
    lastActivityAt: hostRecencyFixture ? 90 : 3,
    ...(hostRecencyFixture ? { model: 'claude-haiku-4-5' } : {}),
  },
  ...(hostRecencyFixture
    ? [
        {
          chatId: 'jobchat-nightly',
          hostId: 'd1',
          permissionMode: 'auto' as const,
          name: 'nightly-job-fixture',
          folder: '/home/tom/projects/bus',
          chatStatus: { state: 'idle', since: 0 },
          status: 'active' as const,
          pinned: false,
          pinnedAt: null,
          disabled: false,
          lastUpdated: 99,
          lastActivityAt: 99,
          jobId: 'job_nightly',
          model: 'claude-opus-4-1',
        },
      ]
    : []),
  {
    chatId: 'chat_bus',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'bus-watch',
    folder: '/home/tom/projects/bus',
    chatStatus: { state: 'running', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 4,
    lastActivityAt: 4,
    // The model this chat resolved to at spawn (spec/04 § Spawn) — shown in
    // the header's folder crumb (ChatHeader.tsx).
    model: 'claude-sonnet-4-6',
    // A pending self-wake (spec/02 § Self-wake) — the bus-watch loop's next
    // tick. Drives the wake bar above the transcript (patch/todo.md — "cron
    // should be visible in a bar above the chat").
    pendingWake: {
      message: 'check whether the 36 has left the depot',
      fireAt: Date.now() + 9 * 60_000,
    },
  },
  // spec/02 § Self-wake — "count the interval from the end of the turn": a
  // loop tick came due while this chat's own turn was still running, so it
  // was absorbed rather than queued (`pendingWake.waiting`). The bar reads
  // "waiting for current turn" instead of a countdown to the stale `fireAt`
  // (`wake-bar.spec.ts`).
  // A chat a cron job re-prompts every 5 minutes, with a pending self-wake too,
  // so the job tick bar can be checked stacked with the wake bar
  // (`job-tick-bar.spec.ts`). The jobs list is served by the fetch stub below.
  {
    chatId: 'chat_job_ticks',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'Resume Cadence Delivery Automation',
    folder: '/home/tom/projects/patch',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 5,
    lastActivityAt: 5,
    pendingWake: {
      message: 'look at the board again',
      fireAt: Date.now() + 9 * 60_000,
    },
  },
  {
    chatId: 'chat_loop_waiting',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'deploy-watch',
    folder: '/home/tom/projects/deploy-watch',
    chatStatus: { state: 'running', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 4,
    lastActivityAt: 4,
    pendingWake: {
      message: 'check whether the deploy finished',
      fireAt: Date.now() - 60_000,
      every: 5 * 60_000,
      waiting: true,
    },
  },
  {
    chatId: 'chat_md',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'July Seasonal Food',
    folder: '/home/tom/projects/portfolio',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 5,
    lastActivityAt: 5,
  },
  // A reply built around a wide many-column table (spec/14 § Wide tables) —
  // drives the table e2e. On its own fixture so the markdown/typography specs'
  // chat keeps its exact shape.
  {
    chatId: 'chat_table',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'Tea prices',
    folder: '/home/tom/projects/portfolio',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 5,
    lastActivityAt: 5,
  },
  {
    chatId: 'chat_longcell',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'Delivery Monitor Setup',
    folder: '/home/tom/projects/portfolio',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 5,
    lastActivityAt: 5,
  },
  // A chat whose permission mode was changed part-way through (spec/02 §
  // Permission mode) — drives the mode-change line e2e. On its own fixture so
  // the transcript-spacing and markdown specs' chats keep their exact shape.
  // A chat whose provider switch went through the budgeted handoff and then
  // failed once (spec/04 § Handoff budget) — drives the divider, the three
  // recovery actions and the linked-chat row e2e.
  {
    chatId: 'chat_handoff',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'long switch',
    folder: '/home/tom/projects/bus',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active' as const,
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 5,
    lastActivityAt: 5,
  },
  {
    chatId: 'chat_perm_mode',
    hostId: 'd1',
    permissionMode: 'acceptEdits' as const,
    name: 'kettle spares',
    folder: '/home/tom/projects/bus',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active' as const,
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 5,
    lastActivityAt: 5,
  },
  // A chat Claude Code itself landed on `plan` (spec/02 § Permission mode's
  // plan-mode exception) — drives the AUTOMATIC mode-change line e2e, proving
  // it reads differently from a person's own switch above.
  {
    chatId: 'chat_perm_mode_auto',
    hostId: 'd1',
    permissionMode: 'plan' as const,
    name: 'overnight refactor',
    folder: '/home/tom/projects/bus',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active' as const,
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 5,
    lastActivityAt: 5,
  },
  // A goal plus a task list (spec/02 § Task list, spec/14 § Main chat panel) —
  // drives the goal-bar / task-bar e2e. Kept on its own fixture so the wake-bar
  // and transcript-spacing specs' chats keep their existing bar stack.
  {
    chatId: 'chat_tasks',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'index-rebuild',
    folder: '/home/tom/projects/bus',
    chatStatus: { state: 'running', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 6,
    lastActivityAt: 6,
    goalSet: workingGoal(),
    todos: [
      { text: 'read the current indexer', status: 'completed' as const },
      { text: 'rebuild the index', status: 'in_progress' as const },
      { text: 'schedule it nightly', status: 'pending' as const },
    ],
  },
  // Open decision cards (spec/09 § patch_decide, spec/14 § Decision cards) —
  // drives the decision-cards e2e: one card of every kind, so the deck steps
  // through yes/no with a draft, single choice, multi choice, free text and an
  // answer card.
  {
    chatId: 'chat_decisions',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'christmas shopping',
    folder: '/home/tom/projects/bus',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 6,
    lastActivityAt: 6,
    decisions: [
      {
        id: 'd-yesno',
        kind: 'yesno' as const,
        title: 'Send the order email to the shop?',
        context: 'The stock pot is back in stock at **£64**. The draft asks them to hold one.',
        draft: {
          label: 'Email to the shop',
          text: 'Hi,\n\nPlease hold one stock pot for collection.\n\nThanks',
        },
        refs: [
          { label: 'Product page', url: 'https://example.com/pot' },
          { label: 'notes.md', path: 'notes.md' },
        ],
        images: [{ url: '/api/chats/chat_decisions/artifact/img1', name: 'pot.png' }],
        createdAt: 1,
      },
      {
        id: 'd-choice',
        kind: 'choice' as const,
        title: 'Which colour?',
        options: ['Red', 'Blue', 'Green'],
        createdAt: 2,
      },
      {
        id: 'd-multi',
        kind: 'choice' as const,
        multi: true,
        title: 'Which stores should I check?',
        options: ['John Lewis', 'Lakeland', 'Amazon'],
        createdAt: 3,
      },
      {
        id: 'd-text',
        kind: 'text' as const,
        title: 'What budget for Rob?',
        createdAt: 4,
      },
      {
        id: 'd-answer',
        kind: 'answer' as const,
        title: 'Delivery dates checked',
        context: 'Everything arrives by the 20th.',
        createdAt: 5,
      },
    ],
  },
  {
    chatId: 'chat_todo',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'christmas shopping list',
    folder: '/home/tom/projects/bus',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 6,
    lastActivityAt: 6,
    decisions: [
      {
        id: 'd-todo',
        kind: 'todo' as const,
        title: 'Things only you can do',
        context: 'Tick each as you finish it; I carry on as you go.',
        items: [
          { id: 'i1', text: 'Post the parcel to Rob', done: true },
          { id: 'i2', text: 'Collect the stock pot', done: false },
          { id: 'i3', text: 'Buy wrapping paper', done: false },
        ],
        createdAt: 1,
      },
    ],
  },
  // Claude Code's own provider-level context (spec/02 § Provider-level
  // context) — drives the ProviderContextPanel e2e. On its own fixture so the
  // goal/task-bar spec's chat keeps its exact bar stack; `providerContext`
  // itself is seeded below via the real `chat.provider_context` reducer, not
  // here (it is event-sourced, never part of the REST hydrate shape).
  {
    chatId: 'chat_provider_context',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'provider context demo',
    folder: '/home/tom/projects/bus',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 6,
    lastActivityAt: 6,
  },
  // System-role furniture rows side by side — drives the furniture-style e2e.
  {
    chatId: 'chat_furniture',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'furniture demo',
    folder: '/home/tom/projects/bus',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 6,
    lastActivityAt: 6,
  },
  // Two type-ahead turns parked behind a running turn (spec/04 ## Message
  // queueing) — drives the queued-message e2e: the hover-revealed promote (↑)
  // next to the remove (×).
  {
    chatId: 'chat_queued',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'queued-fixture',
    folder: '/home/tom/projects/bus',
    chatStatus: { state: 'running', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // A turn the user stopped with nothing queued behind it (spec/14 §
  // Running-turn controls) — drives the stopped-message e2e: the status line
  // plus its Continue, on a chat settled back to idle with no reply and no
  // error.
  {
    chatId: 'chat_stopped',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'stopped-fixture',
    folder: '/home/tom/projects/bus',
    chatStatus: { state: 'idle', since: 0, lastEnd: { turnId: 't-stopped', cause: 'stopped' } },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // A turn cut off by a newer message getting promoted ahead of it (spec/14 §
  // Running-turn controls) — drives the interrupted-message e2e: the muted
  // status line with no action, on a chat that stayed `running` throughout
  // (the promoted turn's own run).
  {
    chatId: 'chat_interrupted',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'interrupted-fixture',
    folder: '/home/tom/projects/bus',
    chatStatus: {
      state: 'running',
      since: 0,
      lastEnd: { turnId: 't-interrupted', cause: 'interrupted' },
    },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // A turn parked on a browser hand-off a message cancels (spec/14 § Running-turn
  // controls): the header pill and the send button name it.
  {
    chatId: 'chat_browser_handoff',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'handoff-fixture',
    folder: '/home/tom/projects/bus',
    chatStatus: {
      state: 'waiting_for_user',
      since: 0,
      waitingOn: 'handoff',
      messageEffect: 'cancels',
      message: 'sign in',
    },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // A running turn with a held message and a stuck one waiting behind it.
  {
    chatId: 'chat_stuck',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'stuck-fixture',
    folder: '/home/tom/projects/bus',
    chatStatus: { state: 'running', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // A forked chat (spec/04 § Branching) — drives the edit/track-switch e2e:
  // the hover-revealed pencil on a user turn and the ‹ 2/2 › switcher on the
  // fork point.
  {
    chatId: 'chat_forked',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'forked-fixture',
    folder: '/home/tom/projects/bus',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // A turn carrying an inline image attachment (spec/14 § Composer) — drives
  // the lightbox e2e: only a real browser can prove the overlay covers the
  // WHOLE window rather than being clipped to the chat panel.
  {
    chatId: 'chat_image',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'image-fixture',
    folder: '/home/tom/projects/bus',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // A turn that fired a run of tools around one file edit (spec/14 § Main chat
  // panel — "Tool runs collapse to one row") — drives the tool-group e2e.
  {
    chatId: 'chat_tools',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'tools-fixture',
    folder: '/home/tom/projects/bus',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // A plan between two command runs — drives the todo card e2e.
  {
    chatId: 'chat_plan',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'plan-fixture',
    folder: '/home/tom/projects/bus',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // A running patch_agent child — drives the delegate transcript layout e2e.
  {
    chatId: 'chat_delegate',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'delegate-fixture',
    folder: '/home/tom/projects/bus',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // Goal, several agents and several artifacts — drives the status list e2e.
  {
    chatId: 'chat_status',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'status-list-fixture',
    folder: '/home/tom/projects/bus',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
    goalSet: workingGoal('build this as you have it now, but it should all actually work'),
  },
  // A run of tools whose AI summary failed — drives the failed-summary marker e2e.
  {
    chatId: 'chat_tools_failed',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'tools-failed-fixture',
    folder: '/home/tom/projects/bus',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // The mockup's call (design/manager-voice-tools): every tool call in the one
  // box style, hand-offs as one row each, the phone mark right of the user's own
  // voice bubbles. Drives the tool-box e2e and the PR screenshots.
  {
    chatId: 'chat_boxes',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'Manager',
    folder: '/home/tom/projects/bus',
    chatStatus: { state: 'running', since: 0 },
    openCallIds: ['w1'],
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // Words said in a call, user and assistant, for the call-mark e2e (spec/07).
  {
    chatId: 'chat_voice',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'voice-fixture',
    folder: '/home/tom/projects/bus',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // A live turn narrating between tool runs — prose, a run, prose, a run, a
  // lone call still in flight — the shape every real agent turn takes. Drives
  // the transcript-rhythm e2e (spec/14 § Breathing room).
  {
    chatId: 'chat_tool_rhythm',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'tool-rhythm-fixture',
    folder: '/home/tom/projects/bus',
    chatStatus: { state: 'running', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // Single tool calls, each outside any run, so the collapsed one-line summary
  // is the ONLY thing on screen for them (spec/14 § Main chat panel — Tool
  // calls) — drives the tool-call summary e2e.
  {
    chatId: 'chat_tool_single',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'single-tool-fixture',
    folder: '/home/tom/projects/bus',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  {
    chatId: 'chat_scroll',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'scroll-fixture',
    folder: '/home/tom/projects/bus',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  {
    chatId: 'chat_long_history',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'long-history-fixture',
    folder: '/home/tom/projects/bus',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // No seeded timeline — driven live via `__store.applyEvent` by the spec
  // itself (a re-delivered history read doesn't duplicate/reorder tool
  // calls — spec/12 § "No message deduplication beyond seq").
  {
    chatId: 'chat_replay_dupe',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'replay-dupe-fixture',
    folder: '/home/tom/projects/bus',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // No seeded timeline — driven live via `__store.applyEvent` by the spec
  // itself (spec/04 § Activity: the server's host-link-lost notice must
  // disappear from the transcript once the host comes back).
  {
    chatId: 'chat_daemon_blip',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'daemon-blip-fixture',
    folder: '/home/tom/projects/bus',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // A patch_notify call carrying a deepLink (spec/09 § `### push`, spec/14 ##
  // Main chat panel) — drives the tappable-link-on-the-collapsed-summary e2e.
  {
    chatId: 'chat_deeplink',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'deeplink-fixture',
    folder: '/home/tom/projects/bus',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // A `Skill` tool call (spec/14 ## Main chat panel — the Skill tool-call
  // link + tooltip) — drives the "links to the skill's SKILL.md, tooltip
  // shows its description" e2e. Folder matches `?editor=browse`'s stub tree,
  // which already has `.claude/skills/plant/SKILL.md`.
  {
    chatId: 'chat_skill',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'skill-call-fixture',
    folder: '/home/tom/projects/bus',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // A sent message naming a skill at its start and mid-sentence (spec/14 §
  // Skill chips in sent messages) — drives skill-chip-sent.spec.ts. Same
  // folder as `chat_skill`, so `?fileStub=skill` has the plant SKILL.md.
  {
    chatId: 'chat_skill_sent',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'skill-sent-fixture',
    folder: '/home/tom/projects/bus',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // A tool result carrying an Anthropic image content block (spec/14 § Tool
  // calls) — drives the "renders as a picture, not raw base64" e2e.
  {
    chatId: 'chat_tool_image',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'tool-image-fixture',
    folder: '/home/tom/projects/portfolio',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // A tool call folded together with its own result (spec/14 § Tool calls) —
  // drives the "one row, not two" e2e.
  {
    chatId: 'chat_tool_paired',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'tool-paired-fixture',
    folder: '/home/tom/projects/portfolio',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // A published artifact (spec/14 § Artifacts) — drives the artifact-as-tab e2e.
  {
    chatId: 'chat_artifact',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'artifact-fixture',
    folder: '/home/tom/projects/portfolio',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  {
    chatId: 'chat_artifact_kinds',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'artifact-kinds-fixture',
    folder: '/home/tom/projects/portfolio',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // An MCP App (SEP-1865): an `mcp__dash__show` call whose template runs in a frame.
  {
    chatId: 'chat_mcp_app',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'mcp-app-fixture',
    folder: '/home/tom/projects/portfolio',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // A `view_file` call showing a page inline (spec/14 § Viewing files).
  {
    chatId: 'chat_view_file',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'view-file-fixture',
    folder: '/home/tom/projects/portfolio',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // A `view_file` call showing an image inline (spec/14 § Viewing files) —
  // drives the click-to-lightbox e2e.
  {
    chatId: 'chat_view_file_image',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'view-file-image-fixture',
    folder: '/home/tom/projects/portfolio',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // A `view_file` call handing over a Word document (spec/14 § Viewing files) —
  // a download card, not a frame.
  {
    chatId: 'chat_view_file_docx',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'view-file-docx-fixture',
    folder: '/home/tom/projects/portfolio',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // A `view_file` call showing a PDF inline (spec/14 § Viewing files) — same
  // sandboxed-frame treatment as an HTML page, not the image/lightbox path.
  {
    chatId: 'chat_view_file_pdf',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'view-file-pdf-fixture',
    folder: '/home/tom/projects/portfolio',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // Archived chat — reuses the portfolio folder (no new sidebar folder row) and,
  // being archived, lives in the collapsed Archived section so it doesn't alter
  // the active list. `?chat=chat_archived` opens it in the main panel to verify
  // the Archived banner + Unarchive control (patch/todo.md).
  {
    chatId: 'chat_archived',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'old cleanup',
    folder: '/home/tom/projects/portfolio',
    chatStatus: { state: 'idle', since: 0 },
    status: 'archived',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // A chat another chat launched with patch_spawn. `?chat=chat_launched` opens
  // it to verify the "Started by" bar.
  {
    chatId: 'chat_launcher',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'release planner',
    folder: '/home/tom/projects/portfolio',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  {
    chatId: 'chat_launched',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'changelog draft',
    folder: '/home/tom/projects/portfolio',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    parentChatId: 'chat_launcher',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // Hidden chat (spec/04 § Hidden) — running, but out of the active list, so it
  // lives only in the collapsed Hidden section and leaves every other list as
  // it was. `?chat=chat_hidden` opens it to verify the Hidden banner + Show.
  {
    chatId: 'chat_hidden',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'inbox triage run',
    folder: '/home/tom/projects/portfolio',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    hidden: true,
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  {
    chatId: 'chat_user_fits_measure',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'user-fits-measure-fixture',
    folder: '/home/tom/projects/portfolio',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // A long-unbroken-string fixture (todo item: "long text in a message flows
  // over the edge of the message box") — drives the message-overflow e2e.
  {
    chatId: 'chat_long_text',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'long-text-fixture',
    folder: '/home/tom/projects/portfolio',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // A user message typed with single newlines — drives the user-newlines e2e.
  {
    chatId: 'chat_user_newlines',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'user-newlines-fixture',
    folder: '/home/tom/projects/portfolio',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // spec/14 § Messages — Long user messages collapse (accordion) — drives
  // the accordion-collapse e2e.
  {
    chatId: 'chat_long_user_message',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'long-user-message-fixture',
    folder: '/home/tom/projects/portfolio',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // A job-spawned chat (spec/08 § Action) — drives the job-trigger e2e: the
  // first user turn (the job's raw prompt/payload) renders as quiet
  // furniture, not a plain user bubble; a later, normal user reply does not.
  {
    chatId: 'chat_job_trigger',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'job-trigger-fixture',
    folder: '/home/tom/projects/bus',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
    ...(openingJobTriggerFixture ? { jobId: 'job_bus_watch' } : {}),
  },
  {
    chatId: 'chat_job_trigger_unloaded',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'job-trigger-unloaded-fixture',
    folder: '/home/tom/projects/unloaded',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
    ...(openingUnloadedFixture ? { jobId: 'job_bus_watch' } : {}),
  },
  // spec/14 § Job trigger turn — drives the later-fire half of the e2e: a
  // `continue`/`message` action's fire into this chat carries its own
  // `jobTrigger` flag and gets the same quiet treatment, even though it is
  // not the chat's first turn and this chat carries no `jobId` at all — proof
  // the flag is read per-message, not inferred from job-chat membership.
  {
    chatId: 'chat_job_trigger_later_fire',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'job-trigger-later-fire-fixture',
    // A folder of its own, and deliberately NOT sharing any substring with
    // another fixture's folder name (`bus`, `garden`, `portfolio`, …): several
    // sidebar e2e specs locate a folder header by `hasText`, which is a
    // substring match, so e.g. `bus-watch-2` would double-match the existing
    // `.../bus` fixture's header.
    folder: '/home/tom/projects/triggers',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // spec/08 § Subscriptions — drives the webhook-subscription e2e: the card asking to allow a
  // subscription and a request it delivered.
  {
    chatId: 'chat_webhook_sub',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'Christmas parcels',
    folder: '/home/tom/projects/portfolio',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // spec/14 § Background task completions — drives the raw-notification e2e: a
  // replayed chat where a background task's whole `<task-notification>` block
  // arrived as a user turn.
  {
    chatId: 'chat_task_notification',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'task-notification-fixture',
    folder: '/home/tom/projects/patch',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // spec/14 § Main chat panel — Background task bar. An idle chat with two
  // background tasks still running and a third already finished, so the bar has
  // a count to get wrong and a completion to have honoured.
  {
    chatId: 'chat_bgtask',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'background-task-fixture',
    folder: '/home/tom/projects/patch',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
    // spec/14 § Status badges — the same two tasks, as the host reports them
    // on `chat.state`. The sidebar never sees this chat's transcript, so this
    // count is all its row has to go on; it matches the bar's deliberately, so
    // the two readouts can be checked against each other in one browser.
    backgroundTasks: 2,
  },
  // spec/14 § Status badges — `agents`: an idle chat with two sub-agents
  // running and nothing else. The host counts them in `backgroundTasks` too
  // (2) and names the share that is agents in `runningAgents`.
  {
    chatId: 'chat_agents',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'agents-fixture',
    folder: '/home/tom/projects/patch',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
    backgroundTasks: 2,
    runningAgents: 2,
  },
  // job-editor-origin e2e (job-editor-back.spec.ts) — a chat whose transcript
  // carries a `patch_job_create` row with an Open job link, so the spec can
  // click through into the editor and prove Back returns HERE rather than
  // always landing on the jobs list.
  {
    chatId: 'chat_job_open_link',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'job-open-link-fixture',
    folder: '/home/tom/projects/bus',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // spec/14 § Status badges — `monitoring`: a self-wake armed and nothing else
  // going on. `activity: 'idle'` (not `running`, which would show `working`
  // first) and no `backgroundTasks`/unread — the ONLY signal is `pendingWake`.
  {
    chatId: 'chat_monitoring',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'monitoring-fixture (self-wake armed)',
    folder: '/home/tom/projects/patch',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
    pendingWake: { message: 'check back in 10 minutes', fireAt: Date.now() + 600_000 },
  },
  // spec/14 § Status badges — a declared `question` (`patch_ask_human`) drives
  // the SAME `permission` badge as a native pending request ("same difference
  // as needs you"). `activity: 'idle'` deliberately: a declared question is
  // not a blocking SDK gate, so `awaiting-permission` never applies here — the
  // badge has to come from `statusKind` alone or this fixture proves nothing.
  {
    chatId: 'chat_declared_question',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'declared-question-fixture (patch_ask_human)',
    folder: '/home/tom/projects/patch',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
    statusKind: 'question' as const,
    statusSummary: 'Grant Screen Recording permission in System Settings',
  },
  // An unanswered `AskUserQuestion` card mid-transcript — drives the Other-box
  // e2e (spec/14 § Main chat panel — Question prompts): `↵`/`⇧↵` insert a
  // newline in the free-text answer, `⌘↵`/`Ctrl↵` send. `activity: 'idle'`
  // deliberately, even though a real pending question would be
  // `awaiting-permission`: the card is drawn from the TIMELINE entry, not the
  // row's activity, and an `awaiting-permission` row can never be marked read,
  // so it would permanently break `attention-empty-spacing.spec.ts`'s
  // mark-everything-read empty state.
  {
    chatId: 'chat_question',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'question-fixture',
    folder: '/home/tom/projects/patch',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // Two pending questions on the host's clock: one with a whole minute left
  // and one about to run out, so the countdown ring can be watched depleting
  // AND watched reaching zero in a single load (spec/14 § Main chat panel —
  // Question prompts). `activity: 'idle'` for the same reason as
  // `chat_question` above.
  {
    chatId: 'chat_question_timer',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'question-timer-fixture',
    folder: '/home/tom/projects/patch',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // Every state of the question card at once, next to a real approval card, so
  // the styling e2e can compare them in one screenshot and one page load:
  // pending / answered / unreadable question, plus a pending and an answered
  // approval (spec/14 § Main chat panel — Question prompts, § Permission
  // prompts). `activity: 'idle'` for the same reason as `chat_question` above.
  {
    chatId: 'chat_question_styles',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'question-styles-fixture',
    folder: '/home/tom/projects/patch',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // Screen control's first-use card (design/screen-first-use): the e2e walks it from asking,
  // through waiting on the computer, to Ready.
  {
    chatId: 'chat_screen_first_use',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'screen-first-use-fixture',
    folder: '/home/tom/projects/patch',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // A resolved `AskUserQuestion` in every shape its stored answer can take —
  // single-select, multi-select, and free-text `Other` — so the e2e can prove
  // a real browser still paints the SELECTION on an answered card rather than
  // just the "Answered" outcome (Todoist: "patch previous question answers
  // are not being stored"; spec/14 § Main chat panel — Question prompts).
  // `activity: 'idle'` for the same reason as `chat_question` above.
  {
    chatId: 'chat_question_answered',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'question-answered-fixture',
    folder: '/home/tom/projects/patch',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // Deliberately NO timeline fixture: its transcript comes only from the
  // device's own IndexedDB cache, so a spec can seed that and `page.reload()`
  // the way a real restart does (transcript-cache-question.spec.ts).
  {
    chatId: 'chat_cache_question',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'cache-question-fixture',
    folder: '/home/tom/projects/patch',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // A chat whose last turn failed with the provider's context_length_exceeded.
  {
    chatId: 'chat_context_overflow',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'context-overflow-fixture',
    folder: '/home/tom/projects/bus',
    chatStatus: { state: 'failed', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  {
    chatId: 'chat_turn_stopped',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'chat_turn_stopped-fixture',
    folder: '/home/tom/projects/bus',
    chatStatus: { state: 'failed', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  {
    chatId: 'chat_old_host_failure',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'chat_old_host_failure-fixture',
    folder: '/home/tom/projects/bus',
    chatStatus: { state: 'failed', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  {
    chatId: 'chat_failure_attempt',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'chat_failure_attempt-fixture',
    folder: '/home/tom/projects/bus',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // A chat blocked on a usage limit with NO resume armed — auto-resume off
  // (spec/12). The host publishes the structured block and no
  // `rateLimitResumingAt`, and reports the failure in patch's own words; the
  // provider's sentence about a monthly spend limit is not part of it.
  {
    chatId: 'chat_limit_blocked',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'limit-blocked-fixture',
    folder: '/home/tom/projects/bus',
    chatStatus: {
      state: 'paused',
      since: 0,
      limit: {
        accountId: 'default',
        accountLabel: 'Default',
        scope: 'week' as const,
        utilization: 1,
        resetsAt: Date.now() + 3 * 3_600_000,
        overageBlocked: true,
        overageReason: 'org_level_disabled_until',
        message:
          "Claude Code returned an error result: You've hit your monthly spend limit · raise it at claude.ai/settings/usage?from=cc_cli_limit_message · your weekly limit resets Sep 15, 4am (UTC)",
        next: 'ask' as const,
      },
    },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // The same limit, with its stated reset already BEHIND us and the turn still
  // un-run (spec/12). Drives the e2e for what the notice says once the wait is
  // over, and for it withdrawing itself the moment the chat reports a turn in
  // flight.
  {
    chatId: 'chat_limit_past_reset',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'limit-past-reset-fixture',
    folder: '/home/tom/projects/bus',
    chatStatus: {
      state: 'paused',
      since: 0,
      limit: {
        accountId: 'default',
        accountLabel: 'Default',
        scope: 'session' as const,
        utilization: 1,
        resetsAt: Date.now() - 20 * 60_000,
        message: "Claude Code returned an error result: You've hit your monthly spend limit",
        next: 'ask' as const,
      },
    },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // The exact reproduction of Todoist "patch error is wrong": a limitBlock
  // whose resetsAt is literally epoch 0 (an upstream header/probe reading
  // gone wrong — see @patch/auth's claude-usage.test.ts and host's
  // limit-block-invented-reset.test.ts). Must render exactly like "no reset
  // stated" — no countdown/elapsed text — never `now - 0`, the ~56-year gap
  // that read "That was 20690 days 23 hours ago".
  {
    chatId: 'chat_limit_epoch_reset',
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: 'limit-epoch-reset-fixture',
    folder: '/home/tom/projects/bus',
    chatStatus: {
      state: 'paused',
      since: 0,
      limit: {
        accountId: 'default',
        accountLabel: 'Default',
        scope: 'session' as const,
        utilization: 1,
        resetsAt: 0,
        message: "Claude Code returned an error result: You've hit your monthly spend limit",
        next: 'ask' as const,
      },
    },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  // A row naming neither a host nor a folder — the shape chatStore's `emptyRow`
  // seeds optimistically before `chat.spawned` lands. Drives the header-crumb
  // e2e: with nothing known the crumb must draw nothing at all, rather than its
  // separators and a placeholder (spec/14 § Chat panel header).
  {
    chatId: 'chat_no_folder',
    hostId: '',
    permissionMode: 'auto' as const,
    name: 'no-folder-fixture',
    folder: '',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
  },
  ...GOAL_ROWS,
  // The agents of chat_status: ordinary chats, in no list, opened from the agent row.
  ...(new URLSearchParams(window.location.search).get('chat') === 'chat_status'
    ? STATUS_AGENTS.map(([id, name]) => ({
        chatId: id,
        hostId: 'd1',
        permissionMode: 'auto' as const,
        name,
        folder: '/home/tom/projects/bus',
        chatStatus: { state: 'running', since: 0 },
        status: 'active' as const,
        pinned: false,
        pinnedAt: null,
        disabled: false,
        lastUpdated: 0,
        lastActivityAt: 0,
        subagentOf: 'chat_status',
      }))
    : []),
]);

// The server stamps every row with the account's read mark: a fixture starts with one unread message unless a fixture says otherwise.
for (const row of Object.values(useChatStore.getState().chats)) {
  useChatStore.getState().patchRow(row.chatId, { readSeq: -1, lastMessageSeq: 0 });
}
// Quiet fixtures start read.
for (const id of ['chat_bgtask', 'chat_agents', 'chat_monitoring']) {
  useChatStore.getState().patchRow(id, { readSeq: 0 });
}

// A markdown reply with headings, paragraphs, a rule and both list kinds (one
// of them nested), so the transcript e2e can assert headings render in the BODY
// font (not Fraunces serif), the `---` is a quiet low-opacity divider, block
// spacing is tight, and list markers survive the CSS reset (spec/14 § Type,
// § Breathing room → List markers). Seeded on BOTH chat_bus (existing
// composer/transcript spec) and chat_md.
const markdownReply: ChatEventEntry[] = [
  { seq: 1, kind: 'message', role: 'user', content: 'whats in season in july' },
  {
    seq: 2,
    kind: 'message',
    role: 'assistant',
    content: [
      '## Endozoochory',
      'Peak sunlight means maximum sugar conversion in the fruit.',
      '',
      '- Blackcurrants',
      '- Gooseberries',
      '  - Hinnonmaki Red',
      '',
      '---',
      '',
      '## Legume Pods',
      'Nitrogen-fixing roots invest the surplus protein into the seed.',
      '',
      '1. Broad beans',
      '2. Mangetout',
      '',
      'Pick them with `harvest()`:',
      '',
      '```js',
      "const pods = harvest('mangetout');",
      'return pods.length;',
      '```',
    ].join('\n'),
  },
];
// A reply whose substance is a WIDE table — ten narrow columns, the shape an
// agent produces when it compares options, and the shape the 780px reading
// measure cannot hold (spec/14 § Wide tables). Carries a prose paragraph in the
// same message (which must stay at the measure) and a two-column table (which
// must stay at its own natural width rather than being stretched), so one
// fixture covers all three behaviours.
const wideTableReply: ChatEventEntry[] = [
  { seq: 1, kind: 'message', role: 'user', content: 'compare the darjeeling sellers' },
  {
    seq: 2,
    kind: 'message',
    role: 'assistant',
    content: [
      'Ten sellers ship a first-flush Darjeeling to the UK, and the delivered',
      'price per 100g is the only figure that ranks them honestly, since the',
      'pack sizes and the postage both move.',
      '',
      '| Product | Size | Goods | Delivery | Delivered | £/100g | Estate named | Harvest date | Milk? | Stock |',
      '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
      '| Rare Tea Co | 50g | £21.50 | £3.95 | £25.45 | £50.90 | Jungpana | 1st flush 2026 | no | in stock |',
      '| Postcard Teas | 100g | £18.00 | £4.50 | £22.50 | £22.50 | Gopaldhara | 2nd flush 2026 | both | in stock |',
      '| Canton Tea | 125g | £36.00 | £0.00 | £36.00 | £28.80 | Castleton | 1st flush 2026 | no | backorder |',
      '| Tea Palace | 200g | £29.95 | £5.95 | £35.90 | £17.95 | Margaret Hope | autumnal 2025 | both | in stock |',
      '',
      'The rest are blends sold under a regional name, so the estate column is',
      'the one that actually separates them.',
      '',
      '| Grade | Leaf |',
      '| --- | --- |',
      '| FTGFOP | whole |',
      '| BOP | broken |',
    ].join('\n'),
  },
];
// A 4-column table with long cells and an unbreakable URL, the phone-width shape
// from the Delivery Monitor Setup chat (spec/14 § Wide tables).
const longCellTableReply: ChatEventEntry[] = [
  { seq: 1, kind: 'message', role: 'user', content: 'set up the delivery monitor' },
  {
    seq: 2,
    kind: 'message',
    role: 'assistant',
    content: [
      '| Step | What it does | Where it runs | Source |',
      '| --- | --- | --- | --- |',
      '| Poll the carrier | Checks every tracking number against the carrier page and records each status change | Server cron, every fifteen minutes | https://tracking.example.com/parcels/status/abcdef0123456789abcdef0123456789 |',
      '| Notify | Sends a push to the phone when the status changes to out for delivery | FCM from the server | https://notifications.example.com/v1/projects/delivery-monitor/messages:send |',
    ].join('\n'),
  },
];
// A `Monitor` call on the bus-watch chat, predating `Monitor`/`TaskStop` being
// disallowed (spec/14 § Monitors (historical)): the tool call plus the result
// that reports its task id. Proves a pre-existing transcript still replays
// the call as an ordinary tool-call row — it is no longer a background-task-
// bar row.
const monitorEntries: ChatEventEntry[] = [
  {
    seq: 3,
    kind: 'tool_call',
    tool: 'Monitor',
    toolArgs: {
      command: 'tail -f /var/log/bus.log | grep --line-buffered "36 departed"',
      description: 'departures on the 36',
      persistent: true,
    },
    callId: 'call-monitor-1',
  },
  {
    seq: 4,
    kind: 'tool_result',
    tool: 'Monitor',
    toolResult:
      'Monitor started (task task_bus36, persistent — runs until TaskStop or session end).',
    callId: 'call-monitor-1',
  },
];
// A webhook subscription's delivery: the request the sender stamped on the turn.
const webhookEvent = {
  payload: {
    from: '"Royal Mail" &lt;noreply@royalmail.com&gt;',
    subject: 'Out for delivery',
    preview: 'Your parcel from Lakeland is out for delivery',
  },
  headers: {},
  webhook: { id: 'a_phone', name: 'Phone' },
};
// A context compression part-way through the chat (spec/14 § Context
// compression) — the quiet one-line disclosure that expands to the figures.
const compactionEntry: ChatEventEntry = {
  seq: 3,
  kind: 'line',
  line: {
    type: 'compaction',
    trigger: 'auto',
    preTokens: 168165,
    postTokens: 42118,
    durationMs: 3210,
  },
};
// A permission-mode change made part-way through the conversation (spec/02 §
// Permission mode) — the quiet rule the transcript draws where it happened,
// with turns either side of it.
const permissionModeEntries: ChatEventEntry[] = [
  { seq: 1, kind: 'message', role: 'user', content: 'find me a replacement lid' },
  { seq: 2, kind: 'message', role: 'assistant', content: 'No UK spares exist for it.' },
  {
    seq: 3,
    kind: 'line',
    line: { type: 'approval_mode', mode: 'acceptEdits' },
  },
  { seq: 4, kind: 'message', role: 'user', content: 'try the repair caf\u00e9s then' },
];
// The plan-mode exception (spec/02 \u00a7 Permission mode): Claude Code itself
// landed the chat on `plan` rather than the mode the turn was given, so the
// same quiet rule is drawn \u2014 with a note that it was Claude Code's doing, not
// the mode control.
const permissionModeAutomaticEntries: ChatEventEntry[] = [
  { seq: 1, kind: 'message', role: 'user', content: 'run the whole refactor overnight' },
  {
    seq: 2,
    kind: 'line',
    line: { type: 'approval_mode', mode: 'plan', automatic: true },
  },
  { seq: 3, kind: 'message', role: 'assistant', content: 'Starting in plan mode.' },
];
// A turn that fired six tools around one file edit: the run before the edit and
// the run after it each collapse to a single row, while the edit keeps its own
// row and inline diff (spec/14 § Main chat panel — "Tool runs collapse to one
// row").
// See `chat_tool_rhythm` above.
const toolRhythmEntries: ChatEventEntry[] = [
  {
    seq: 1,
    kind: 'message',
    role: 'user',
    content: 'tidy the poller',
    messageAt: 1760000000000 + 1000,
  },
  {
    seq: 2,
    kind: 'message',
    role: 'assistant',
    content: 'Looking at the poller first.',
    messageAt: 1760000000000 + 2000,
  },
  {
    seq: 3,
    kind: 'tool_call',
    tool: 'Grep',
    toolArgs: { pattern: 'timeout' },
    callId: 'r1',
  },
  { seq: 4, kind: 'tool_result', tool: 'Grep', toolResult: { files: 2 }, callId: 'r1' },
  {
    seq: 5,
    kind: 'tool_call',
    tool: 'Read',
    toolArgs: { file_path: 'src/poll.ts' },
    callId: 'r2',
  },
  { seq: 6, kind: 'tool_result', tool: 'Read', toolResult: { lines: 120 }, callId: 'r2' },
  {
    seq: 7,
    kind: 'message',
    role: 'assistant',
    content: 'Now running the tests.',
    messageAt: 1760000000000 + 7000,
  },
  {
    seq: 8,
    kind: 'tool_call',
    tool: 'Bash',
    toolArgs: { command: 'pnpm test', description: 'Run the suite' },
    callId: 'r3',
  },
  { seq: 9, kind: 'tool_result', tool: 'Bash', toolResult: { code: 0 }, callId: 'r3' },
  {
    seq: 10,
    kind: 'tool_call',
    tool: 'Bash',
    toolArgs: { command: 'pnpm lint', description: 'Lint' },
    callId: 'r4',
  },
  { seq: 11, kind: 'tool_result', tool: 'Bash', toolResult: { code: 0 }, callId: 'r4' },
  {
    seq: 12,
    kind: 'message',
    role: 'assistant',
    content: 'Building it.',
    messageAt: 1760000000000 + 12000,
  },
  {
    seq: 13,
    kind: 'tool_call',
    tool: 'Bash',
    toolArgs: { command: 'pnpm build' },
    callId: 'r5',
  },
];

// A two-command run with call ids, so a test can attach a tool-run summary to it.
const planEntries: ChatEventEntry[] = [
  { seq: 0, kind: 'message', role: 'user', content: 'fix the host' },
  {
    seq: 1,
    kind: 'tool_call',
    tool: 'Bash',
    toolArgs: { command: 'ls' },
    callId: 'plan-b1',
  },
  { seq: 2, kind: 'tool_result', toolResult: 'a', callId: 'plan-b1' },
  {
    seq: 3,
    kind: 'tool_call',
    tool: 'TodoWrite',
    toolArgs: {
      todos: [
        { content: 'Diagnose host offline', status: 'completed', activeForm: 'Diagnosing' },
        { content: 'Fix the Mac host', status: 'in_progress', activeForm: 'Fixing' },
        { content: 'Verify both are working', status: 'pending', activeForm: 'Verifying' },
      ],
    },
    callId: 'plan-t1',
  },
  { seq: 4, kind: 'tool_result', toolResult: 'ok', callId: 'plan-t1' },
];
const toolRunFailedEntries: ChatEventEntry[] = [
  { seq: 1, kind: 'message', role: 'user', content: 'run the checks' },
  { seq: 2, kind: 'tool_call', tool: 'Bash', callId: 'f1', toolArgs: { command: 'ls' } },
  { seq: 3, kind: 'tool_result', tool: 'Bash', callId: 'f1', toolResult: { stdout: '' } },
  { seq: 4, kind: 'tool_call', tool: 'Bash', callId: 'f2', toolArgs: { command: 'pwd' } },
  { seq: 5, kind: 'tool_result', tool: 'Bash', callId: 'f2', toolResult: { stdout: '' } },
];

const toolRunEntries: ChatEventEntry[] = [
  { seq: 1, kind: 'message', role: 'user', content: 'bump the timeout' },
  {
    seq: 2,
    kind: 'tool_call',
    callId: 'h1',
    startedAt: 1_700_000_000_000 + 1_000,
    tool: 'Grep',
    toolArgs: { pattern: 'timeout' },
  },
  {
    seq: 3,
    kind: 'tool_result',
    callId: 'h1',
    tool: 'Grep',
    toolResult: { files: ['src/poll.ts'] },
  },
  {
    seq: 4,
    kind: 'tool_call',
    callId: 'h2',
    startedAt: 1_700_000_000_000 + 2_000,
    tool: 'Read',
    toolArgs: { file_path: 'src/poll.ts' },
  },
  { seq: 5, kind: 'tool_result', callId: 'h2', tool: 'Read', toolResult: { lines: 120 } },
  {
    seq: 6,
    kind: 'tool_call',
    callId: 'h3',
    startedAt: 1_700_000_000_000 + 3_000,
    tool: 'Glob',
    toolArgs: { pattern: 'src/**/*.ts' },
  },
  { seq: 7, kind: 'tool_result', callId: 'h3', tool: 'Glob', toolResult: { matches: 12 } },
  {
    seq: 8,
    kind: 'tool_call',
    callId: 'h4',
    startedAt: 1_700_000_000_000 + 4_000,
    tool: 'Edit',
    toolArgs: {
      file_path: 'src/poll.ts',
      old_string: 'const timeout = 5_000;\n',
      new_string: 'const timeout = 30_000;\n',
    },
  },
  { seq: 9, kind: 'tool_result', callId: 'h4', tool: 'Edit', toolResult: { ok: true } },
  {
    seq: 10,
    kind: 'tool_call',
    callId: 'h5',
    startedAt: 1_700_000_000_000 + 5_000,
    tool: 'Bash',
    toolArgs: { command: 'pnpm test' },
  },
  { seq: 11, kind: 'tool_result', callId: 'h5', tool: 'Bash', toolResult: { code: 0 } },
  {
    seq: 12,
    kind: 'tool_call',
    callId: 'h6',
    startedAt: 1_700_000_000_000 + 6_000,
    tool: 'Read',
    toolArgs: { file_path: 'src/poll.ts' },
  },
  { seq: 13, kind: 'tool_result', callId: 'h6', tool: 'Read', toolResult: { lines: 120 } },
  { seq: 14, kind: 'message', role: 'assistant', content: 'Done — 5s to 30s.' },
];
// Three calls that each sit ALONE between turns, so none of them folds into a
// run: one carrying its own description, one named only by the file it read,
// and one with nothing nameable at all (spec/14 § Main chat panel — Tool
// calls).
const singleToolEntries: ChatEventEntry[] = [
  { seq: 0, kind: 'message', role: 'user', content: 'did the deploy go through?' },
  {
    seq: 1,
    kind: 'tool_call',
    tool: 'Bash',
    toolArgs: {
      command: 'tail -n 50 /var/log/deploy.log',
      description: 'Check the deploy log for errors',
      timeout: 120000,
    },
    callId: 'call-single-bash',
  },
  {
    seq: 2,
    kind: 'tool_result',
    tool: 'Bash',
    toolResult: { code: 0 },
    callId: 'call-single-bash',
  },
  { seq: 3, kind: 'message', role: 'assistant', content: 'Clean — no errors.' },
  { seq: 4, kind: 'message', role: 'user', content: 'what does the poller do?' },
  {
    seq: 5,
    kind: 'tool_call',
    tool: 'Read',
    toolArgs: { file_path: 'src/poll.ts' },
    callId: 'call-single-read',
  },
  {
    seq: 6,
    kind: 'tool_result',
    tool: 'Read',
    toolResult: { lines: 120 },
    callId: 'call-single-read',
  },
  { seq: 7, kind: 'message', role: 'assistant', content: 'It polls every 30s.' },
  { seq: 8, kind: 'message', role: 'user', content: 'fetch the changelog' },
  // Not TodoWrite: that now renders as a checklist card, not a tool row.
  {
    seq: 9,
    kind: 'tool_call',
    tool: 'ToolSearch',
    toolArgs: { query: 'select:WebFetch', max_results: 1 },
    callId: 'call-single-toolsearch',
  },
];
// Two unresolved `AskUserQuestion` questions in one request, so the e2e can
// exercise BOTH a complete card (⌘↵ sends) and an incomplete one (⌘↵ must not).
const questionEntries: ChatEventEntry[] = [
  { seq: 0, kind: 'message', role: 'user', content: 'sort out the dates' },
  {
    seq: 1,
    kind: 'permission',
    tool: 'AskUserQuestion',
    requestId: 'req-harness-question',
    callId: 'call-harness-question',
    toolArgs: {
      questions: [
        {
          header: 'Library',
          question: 'Which date library should we use?',
          multiSelect: false,
          options: [
            { label: 'date-fns', description: 'Tree-shakeable, function per format.' },
            { label: 'Luxon', description: 'Rich zone handling, bigger bundle.' },
          ],
        },
        {
          header: 'Scope',
          question: 'Where should it be applied?',
          multiSelect: false,
          options: [
            { label: 'Everywhere', description: 'All surfaces at once.' },
            { label: 'Web only', description: 'Leave mobile alone for now.' },
          ],
        },
      ],
    },
  },
];
// The countdown ring's fixture. Deadlines are relative to LOAD, not absolute:
// an absolute instant baked into the file would be long past by the time any
// spec ran, and every card would render already expired.
//
// `SHORT_WINDOW_MS` is a real three seconds rather than a faked clock. The ring
// is driven by a `setInterval` inside React, and faking the page clock to skip
// the wait puts the test's timing in charge of React's scheduling as well as
// the card's — three seconds of real waiting is cheaper than debugging that.
const LONG_WINDOW_MS = 60_000;
const SHORT_WINDOW_MS = 3_000;
const questionTimerEntries: ChatEventEntry[] = [
  { seq: 0, kind: 'message', role: 'user', content: 'pick a date library' },
  {
    seq: 1,
    kind: 'permission',
    tool: 'AskUserQuestion',
    requestId: 'req-timer-long',
    callId: 'call-timer-long',
    permissionExpiry: { at: Date.now() + LONG_WINDOW_MS, windowMs: LONG_WINDOW_MS },
    toolArgs: {
      questions: [
        {
          header: 'Library',
          question: 'Which date library should we use?',
          multiSelect: false,
          options: [
            { label: 'date-fns', description: 'Tree-shakeable, function per format.' },
            { label: 'Luxon', description: 'Rich zone handling, bigger bundle.' },
          ],
        },
      ],
    },
  },
  {
    seq: 2,
    kind: 'permission',
    tool: 'AskUserQuestion',
    requestId: 'req-timer-short',
    callId: 'call-timer-short',
    permissionExpiry: { at: Date.now() + SHORT_WINDOW_MS, windowMs: SHORT_WINDOW_MS },
    toolArgs: {
      questions: [
        {
          header: 'Deploy',
          question: 'Ship it now?',
          multiSelect: false,
          options: [
            { label: 'Ship', description: 'Deploy to production.' },
            { label: 'Hold', description: 'Wait for review.' },
          ],
        },
      ],
    },
  },
];
// A resolved `AskUserQuestion` for each shape `permissionAnswers` can take —
// single-select, multi-select, and free-text `Other` — powering
// `question-card-answered.spec.ts`.
const questionAnsweredEntries: ChatEventEntry[] = [
  { seq: 0, kind: 'message', role: 'user', content: 'pick a date library' },
  {
    seq: 1,
    kind: 'permission',
    tool: 'AskUserQuestion',
    requestId: 'req-answered-single',
    callId: 'call-answered-single',
    permissionResolved: 'approve',
    permissionAnswers: { 'Which date library should we use?': 'Luxon' },
    toolArgs: {
      questions: [
        {
          header: 'Library',
          question: 'Which date library should we use?',
          multiSelect: false,
          options: [
            { label: 'date-fns', description: 'Tree-shakeable, function per format.' },
            { label: 'Luxon', description: 'Rich zone handling, bigger bundle.' },
          ],
        },
      ],
    },
  },
  {
    seq: 2,
    kind: 'permission',
    tool: 'AskUserQuestion',
    requestId: 'req-answered-multi',
    callId: 'call-answered-multi',
    permissionResolved: 'approve',
    permissionAnswers: { 'Which features do you want enabled?': 'Search, Sync' },
    toolArgs: {
      questions: [
        {
          header: 'Features',
          question: 'Which features do you want enabled?',
          multiSelect: true,
          options: [
            { label: 'Search', description: 'Full-text search over chats.' },
            { label: 'Export', description: 'Download a transcript.' },
            { label: 'Sync', description: 'Cross-device sync.' },
          ],
        },
      ],
    },
  },
  {
    seq: 3,
    kind: 'permission',
    tool: 'AskUserQuestion',
    requestId: 'req-answered-other',
    callId: 'call-answered-other',
    permissionResolved: 'approve',
    permissionAnswers: { 'Which date library should we use?': 'Temporal, once it ships' },
    toolArgs: {
      questions: [
        {
          header: 'Library',
          question: 'Which date library should we use?',
          multiSelect: false,
          options: [
            { label: 'date-fns', description: 'Tree-shakeable, function per format.' },
            { label: 'Luxon', description: 'Rich zone handling, bigger bundle.' },
          ],
        },
      ],
    },
  },
];
// The question card in all three of its states beside the approval card it must
// NOT look like (spec/14 § Main chat panel — Question prompts). The approval is
// a filled block of the waiting tint; the question is an outlined panel. Both
// are on one chat so `question-card-style.spec.ts` measures them against each
// other in a single load, in both themes.
const questionStyleEntries: ChatEventEntry[] = [
  { seq: 0, kind: 'message', role: 'user', content: 'pick a date library' },
  {
    seq: 1,
    kind: 'permission',
    tool: 'AskUserQuestion',
    requestId: 'req-style-pending',
    callId: 'call-style-pending',
    toolArgs: {
      questions: [
        {
          header: 'Library',
          question: 'Which date library should we use?',
          multiSelect: false,
          options: [
            { label: 'date-fns', description: 'Tree-shakeable, function per format.' },
            { label: 'Luxon', description: 'Rich zone handling, bigger bundle.' },
          ],
        },
        // The two modes on ONE card, so `question-card-multiselect.spec.ts`
        // measures the multi-select rows against the single-select rows beside
        // them in a single load rather than trusting two separate screenshots.
        {
          header: 'Features',
          question: 'Which features do you want enabled?',
          multiSelect: true,
          options: [
            { label: 'Search', description: 'Full-text search over chats.' },
            { label: 'Export', description: 'Download a transcript.' },
          ],
        },
      ],
    },
  },
  {
    seq: 2,
    kind: 'permission',
    tool: 'AskUserQuestion',
    requestId: 'req-style-answered',
    callId: 'call-style-answered',
    permissionResolved: 'approve',
    toolArgs: {
      questions: [
        {
          header: 'Scope',
          question: 'Where should it be applied?',
          multiSelect: false,
          options: [
            { label: 'Everywhere', description: 'All surfaces at once.' },
            { label: 'Web only', description: 'Leave mobile alone for now.' },
          ],
        },
      ],
    },
  },
  {
    // `questions` missing entirely — the shape `parseAskUserQuestion` refuses,
    // which is what draws the unreadable-question card.
    seq: 3,
    kind: 'permission',
    tool: 'AskUserQuestion',
    requestId: 'req-style-broken',
    callId: 'call-style-broken',
    toolArgs: { prompt: 'not the documented shape' },
  },
  {
    seq: 4,
    kind: 'permission',
    tool: 'Bash',
    requestId: 'req-style-approval',
    callId: 'call-style-approval',
    permissionDescription: 'rm -rf node_modules',
  },
  {
    seq: 5,
    kind: 'permission',
    tool: 'Write',
    requestId: 'req-style-approval-done',
    callId: 'call-style-approval-done',
    permissionDescription: 'packages/web/src/index.css',
    permissionResolved: 'approve',
  },
];
// A budgeted provider switch (spec/04 § Handoff budget): the divider the host
// words, the error after a second overflow, and the row left by a linked chat.
const handoffEntries: ChatEventEntry[] = [
  { seq: 1, kind: 'message', role: 'user', content: 'carry on with the refactor' },
  {
    seq: 2,
    kind: 'line',
    line: { type: 'provider_switch', harness: 'openai', model: 'gpt-6-astra', seededMessages: 120 },
  },
  {
    seq: 3,
    kind: 'error',
    errorCode: 'handoff_overflow',
    content:
      'The target model rejected the handoff as too large, even after re-planning it smaller.',
  },
  {
    seq: 4,
    kind: 'line',
    line: { type: 'linked_chat', chatId: 'chat_md' },
  },
];
const T0 = Date.now() - 5 * 60_000;
const boxesEntries: ChatEventEntry[] = [
  {
    seq: 1,
    kind: 'message',
    role: 'user',
    voice: true,
    content: 'Make the living room lights a bit less bright',
    messageAt: T0,
  },
  {
    seq: 2,
    kind: 'tool_call',
    tool: 'mcp__home_assistant__light_turn_on',
    toolArgs: { entity: 'light.living_room', brightness_pct: 60 },
    callId: 'a1',
    startedAt: T0 + 5_000,
  },
  {
    seq: 3,
    kind: 'tool_result',
    tool: 'mcp__home_assistant__light_turn_on',
    callId: 'a1',
    toolResult: { ok: true },
  },
  { seq: 4, kind: 'message', role: 'assistant', voice: true, content: 'Done.' },
  {
    seq: 5,
    kind: 'message',
    role: 'user',
    voice: true,
    content: 'How are my chats getting on?',
    messageAt: T0 + 60_000,
  },
  {
    seq: 6,
    kind: 'message',
    role: 'user',
    voiceHandoff: true,
    content: '[voice hand-off \u2022 web] How are my chats getting on?',
    messageAt: T0 + 61_000,
  },
  {
    seq: 8,
    kind: 'message',
    role: 'user',
    voice: true,
    content: 'Oh, and add salt to the grocery list',
    messageAt: T0 + 70_000,
  },
  {
    seq: 9,
    kind: 'tool_call',
    tool: 'mcp__todoist__add_task',
    toolArgs: { content: 'Salt', project: 'Groceries' },
    callId: 'a2',
    startedAt: T0 + 72_000,
  },
  {
    seq: 10,
    kind: 'tool_result',
    tool: 'mcp__todoist__add_task',
    callId: 'a2',
    toolResult: { ok: true },
  },
  { seq: 11, kind: 'message', role: 'assistant', voice: true, content: 'Added.' },
  {
    seq: 12,
    kind: 'message',
    role: 'user',
    voice: true,
    content: 'Ask the portfolio chat to rebuild the deploy pipeline',
    messageAt: T0 + 200_000,
  },
  {
    seq: 13,
    kind: 'tool_call',
    tool: 'mcp__todoist__get_tasks',
    toolArgs: { project: 'Groceries' },
    callId: 'w1',
    startedAt: Date.now() - 160_000,
  },
];
useChatStore.setState((s) => ({
  running: {
    ...s.running,
    chat_delegate: {
      items: [
        {
          kind: 'agent' as const,
          id: 'sub-1',
          callId: 'call-delegate',
          label: 'resume job',
          status: 'running' as const,
          startedAt: Date.now(),
          canStop: true,
          model: 'claude-sonnet-5-5',
        },
      ],
    },
    chat_status: {
      items: [
        ...STATUS_AGENTS.map(([id, label, status], n) => ({
          kind: 'agent' as const,
          id,
          label,
          status,
          startedAt: Date.now() - (n + 1) * 60_000,
          lastActivityAt: Date.now() - 20_000,
          canStop: true,
        })),
        {
          kind: 'watch' as const,
          id: 'w-1',
          label: 'Build the web package',
          command: 'pnpm build',
          outputFile: '/data/chats/chat_status/watch/w-1.output',
          status: 'running' as const,
          startedAt: Date.now() - 300_000,
          canStop: true,
        },
        {
          kind: 'process' as const,
          id: 'p-1',
          label: 'node',
          command: 'node server.js',
          pid: 4242,
          status: 'running' as const,
          startedAt: Date.now() - 120_000,
          canStop: true,
        },
      ],
    },
    chat_bgtask: {
      items: [
        ['diag-25045', 'Diagnose 25045 test failures', 5_000],
        ['baiw888mq', 'Build web package to compile CSS', 65_000],
      ].map(([id, label, age]) => ({
        kind: 'watch' as const,
        id: id as string,
        label: label as string,
        command: label as string,
        outputFile: `/data/chats/chat_bgtask/watch/${id}.output`,
        status: 'running' as const,
        startedAt: Date.now() - (age as number),
        canStop: true,
      })),
    },
  },
  timelines: {
    ...s.timelines,
    chat_handoff: handoffEntries,
    chat_boxes: boxesEntries,
    chat_bus: [...markdownReply, ...monitorEntries],
    chat_md: [...markdownReply, compactionEntry],
    chat_table: wideTableReply,
    chat_longcell: longCellTableReply,
    chat_perm_mode: permissionModeEntries,
    chat_perm_mode_auto: permissionModeAutomaticEntries,
    chat_tools: toolRunEntries,
    chat_tools_failed: toolRunFailedEntries,
    chat_status: ['Cadence: two products, one platform', 'Flow test report', 'Marketplace audit']
      .map((title, i) => ({
        seq: i + 1,
        kind: 'artifact' as const,
        artifactId: `art-${i}`,
        artifactTitle: title,
        artifactUrl: `/api/chats/chat_status/artifact/art-${i}`,
        artifactRef: { kind: 'artifact' as const, chatId: 'chat_status', artifactId: `art-${i}` },
        artifactPath: `out/art-${i}.html`,
        at: Date.now() - (3 - i) * 20 * 60_000,
      }))
      .concat([
        {
          seq: 4,
          kind: 'artifact' as const,
          artifactId: 'pad-1',
          artifactTitle: 'Top bar redesign',
          artifactUrl: '/pads/pad-1',
          artifactRef: { kind: 'pad' as const, padId: 'pad-1' } as never,
          artifactPath: '',
          at: Date.now() - 5 * 60_000,
        },
      ]),
    'a-1': [
      {
        seq: 0,
        kind: 'message',
        role: 'user',
        content: 'Review and repair the OpenNext setup.',
        at: 0,
      },
      {
        seq: 1,
        kind: 'message',
        role: 'assistant',
        content: 'Reading the build config first.',
        at: 1,
      },
    ],
    chat_delegate: [
      { seq: 0, kind: 'message', role: 'user', content: 'run the job', at: 0 },
      {
        seq: 1,
        kind: 'tool_call',
        tool: 'mcp__patch__patch_agent',
        toolArgs: { prompt: 'Continue an interrupted job: finish it', title: 'resume job' },
        callId: 'call-delegate',
        at: 1,
      },
    ],
    chat_plan: planEntries,
    chat_tool_rhythm: toolRhythmEntries,
    chat_voice: [
      {
        seq: 1,
        kind: 'message',
        role: 'user',
        content: "Okay, we'll restart those then.",
        voice: true,
        at: 1,
      },
      {
        seq: 2,
        kind: 'message',
        role: 'assistant',
        content: 'Restarting the host now.',
        voice: true,
        at: 2,
      },
    ],
    chat_tool_single: singleToolEntries,
    chat_question: questionEntries,
    chat_question_timer: questionTimerEntries,
    chat_question_styles: questionStyleEntries,
    chat_screen_first_use: [
      { seq: 0, kind: 'message', role: 'user', content: 'install the extension in Chrome' },
      { seq: 1, kind: 'message', role: 'assistant', content: 'I need the screen for this.' },
      {
        seq: 2,
        kind: 'permission',
        tool: 'Screen control',
        permissionDescription: 'Use the apps, screen, mouse and keyboard on this computer.',
        requestId: 'req-screen-first-use',
        callId: 'call-screen-first-use',
        toolArgs: {},
      },
    ],
    chat_question_answered: questionAnsweredEntries,
    chat_queued: [
      { seq: 0, kind: 'message', role: 'user', content: 'the running turn', at: 0 },
      {
        seq: 1,
        kind: 'message',
        role: 'user',
        content: 'first queued turn',
        queued: true,
        delivery: { when: 'tool', since: 0 },
        localId: 'q-first',
        at: 1,
      },
      {
        seq: 2,
        kind: 'message',
        role: 'user',
        content: 'second queued turn',
        queued: true,
        delivery: { when: 'tool', since: 0 },
        localId: 'q-second',
        at: 2,
      },
    ],
    chat_browser_handoff: [
      { seq: 0, kind: 'message', role: 'user', content: 'log in to the supplier portal', at: 0 },
      {
        seq: 1,
        kind: 'message',
        role: 'assistant',
        content: 'The portal needs a sign-in. I have opened it in the browser for you.',
        at: 1,
      },
    ],
    chat_stuck: [
      { seq: 0, kind: 'message', role: 'user', content: 'the running turn', at: 0 },
      {
        seq: 1,
        kind: 'message',
        role: 'user',
        content: 'waits for an approval',
        queued: true,
        delivery: { when: 'held', reason: 'approval', since: 0 },
        localId: 's-held',
        at: 1,
      },
      {
        seq: 2,
        kind: 'message',
        role: 'user',
        content: 'has not gone in',
        queued: true,
        delivery: { when: 'stuck', since: Date.now() - 6 * 60_000 },
        localId: 's-stuck',
        at: 2,
      },
    ],
    // The state a chat is in the instant BEFORE the user hits Stop with nothing
    // queued: a turn running, its reply half-streamed. The `chat.stopped` event
    // is then applied for real below, so the fixture is the reducer's own
    // output rather than a hand-written stopped entry.
    chat_stopped: [
      { seq: 0, kind: 'message', role: 'user', content: 'refactor the scheduler', at: 0 },
      {
        seq: 1,
        kind: 'message',
        role: 'assistant',
        content: 'Reading the scheduler',
        streaming: true,
        at: 1,
      },
    ],
    // The state a chat is in the instant BEFORE a queued message gets promoted
    // and interrupts this one: a turn running, its reply half-streamed, same as
    // `chat_stopped` — the only difference is the chat STAYS `running` (the
    // promoted turn's own run), which is what the reducer reads to tell the two
    // apart. `chat.stopped` is applied for real below, as it is for `chat_stopped`.
    chat_interrupted: [
      { seq: 0, kind: 'message', role: 'user', content: 'rename the config module', at: 0 },
      {
        seq: 1,
        kind: 'message',
        role: 'assistant',
        content: 'Looking at the config module',
        streaming: true,
        at: 1,
      },
    ],
    chat_context_overflow: [{ seq: 0, kind: 'message', role: 'user', content: 'carry on', at: 0 }],
    chat_turn_stopped: [
      { seq: 0, kind: 'message', role: 'user', content: 'tidy the changelog', at: 0 },
      {
        seq: 1,
        kind: 'message',
        role: 'assistant',
        content: 'On your question two, the check is part of hands-free mode. Since',
        at: 1,
      },
      {
        seq: 2,
        kind: 'tool_call',
        tool: 'Read',
        toolArgs: { file_path: 'CHANGELOG.md' },
        callId: 'call-stopped-1',
        at: 2,
      },
    ],
    chat_old_host_failure: [{ seq: 0, kind: 'message', role: 'user', content: 'carry on', at: 0 }],
    chat_failure_attempt: [
      { seq: 0, kind: 'message', role: 'user', content: 'carry on', at: 0 },
      {
        seq: 1,
        kind: 'message',
        role: 'assistant',
        content: 'Starting the migration, then',
        at: 1,
      },
    ],
    chat_limit_blocked: [
      { seq: 0, kind: 'message', role: 'user', content: 'ship the thing', at: 0 },
    ],
    chat_forked: [
      { seq: 0, kind: 'message', role: 'user', content: 'the shared prefix turn', at: 0 },
      {
        seq: 1,
        kind: 'message',
        role: 'assistant',
        content: 'prefix reply',
        at: 1,
        branchable: true,
      },
      // The edit's replacement is logged under a fresh seq; the turn it replaced
      // (the fork point, seq 2) belongs to the other track.
      { seq: 6, kind: 'message', role: 'user', content: 'the edited turn', at: 2 },
      {
        seq: 7,
        kind: 'message',
        role: 'assistant',
        content: 'reply on this track',
        at: 3,
        branchable: true,
      },
    ],
    chat_image: [
      {
        seq: 0,
        kind: 'message',
        role: 'user',
        content: '',
        attachments: [
          { id: 'att_shot', name: 'screenshot.png', mimeType: 'image/png', kind: 'image' },
        ],
        at: 0,
      },
    ],
    // A long history so the scroll-behaviour spec has something to scroll.
    chat_scroll: Array.from(
      { length: 40 },
      (_v, i): ChatEventEntry => ({
        seq: i,
        kind: 'message',
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: `history line ${i} — lorem ipsum dolor sit amet consectetur adipiscing.`,
      }),
    ),
    // A transcript far longer than the tail window the web panel paints on open.
    chat_long_history: Array.from(
      { length: 400 },
      (_v, i): ChatEventEntry => ({
        seq: i,
        kind: 'message',
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: `history line ${i} — lorem ipsum dolor sit amet consectetur adipiscing.`,
        // Spread over weeks so the scroll rail has dates to mark.
        messageAt: Date.UTC(2026, 9, 1) + i * 3 * 3_600_000,
      }),
    ),
    chat_deeplink: [
      {
        seq: 0,
        kind: 'tool_call',
        tool: 'patch_notify',
        toolArgs: {
          channel: 'push',
          message: 'Route to the venue is ready',
          deepLink: 'citymapper://directions?startcoord=51.4536,-2.5892&endcoord=51.4816,-2.5952',
        },
        callId: 'call-notify-1',
        at: 0,
      },
    ],
    chat_skill: [
      {
        seq: 0,
        kind: 'tool_call',
        tool: 'Skill',
        toolArgs: { skill: 'plant' },
        callId: 'call-skill-1',
        at: 0,
      },
    ],
    chat_skill_sent: [
      {
        seq: 0,
        kind: 'message',
        role: 'user',
        content: '/plant what is the tree in the garden photo? Same as /tree-history would say?',
        at: 0,
      },
      { seq: 1, kind: 'message', role: 'assistant', content: 'Looking at the photo now.', at: 0 },
      {
        seq: 2,
        kind: 'message',
        role: 'user',
        content:
          'Run /a-very-long-skill-name-that-keeps-going-well-past-the-width-of-a-phone-bubble-without-a-break, then see [the /plant doc](https://example.test) and:\n\n~~~\n/plant\n~~~',
        at: 0,
      },
    ],
    chat_tool_image: [
      {
        seq: 0,
        kind: 'tool_call',
        tool: 'Read',
        toolArgs: { file_path: 'screenshot.png' },
        callId: 'call-tool-image',
      },
      {
        seq: 1,
        kind: 'tool_result',
        tool: 'Read',
        toolResult: {
          content: [
            { type: 'text', text: 'screenshot.png' },
            {
              type: 'image',
              source: {
                type: 'base64',
                media_type: 'image/png',
                data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
              },
            },
          ],
        },
        callId: 'call-tool-image',
        at: 0,
      },
    ],
    // A call and its own result, correlated by callId — must render as ONE row
    // carrying both halves, never as an invocation row plus a result row.
    chat_tool_paired: [
      {
        seq: 0,
        kind: 'tool_call',
        tool: 'Read',
        toolArgs: { file_path: 'src/poll.ts' },
        callId: 'call-paired-1',
        at: 0,
      },
      {
        seq: 1,
        kind: 'tool_result',
        tool: 'Read',
        toolResult: { content: [{ type: 'text', text: 'export const poll = 1;' }] },
        callId: 'call-paired-1',
        at: 1,
      },
    ],
    // spec/14 § Artifacts — a published page, opened as a tab.
    chat_artifact: [
      {
        seq: 0,
        kind: 'artifact',
        artifactId: 'art001',
        artifactTitle: 'Bus times',
        artifactUrl: '/api/chats/chat_artifact/artifact/art001?sig=s',
        artifactRef: { kind: 'artifact', chatId: 'chat_artifact', artifactId: 'art001' },
        artifactPath: 'out/buses.html',
        at: 0,
      },
    ],
    // The three things a card opens, and one it cannot.
    chat_artifact_kinds: [
      {
        seq: 0,
        kind: 'artifact',
        artifactId: 'pad-p1',
        artifactTitle: 'Care screens',
        artifactUrl: '/pads/p1',
        artifactRef: { kind: 'pad', padId: 'p1' },
        artifactPath: 'pad:p1',
        at: 0,
      },
      {
        seq: 1,
        kind: 'artifact',
        artifactId: 'view-v1',
        artifactTitle: 'Which names?',
        artifactUrl: '/views/v1',
        artifactRef: { kind: 'view', chatId: 'chat_artifact_kinds', viewId: 'v1' },
        artifactPath: 'view:v1',
        at: 1,
      },
      {
        seq: 2,
        kind: 'artifact',
        artifactId: 'old-card',
        artifactTitle: 'Unreadable card',
        artifactUrl: '/somewhere/else',
        artifactPath: 'old.html',
        at: 2,
      },
    ],
    // MCP Apps (SEP-1865): the call's tool declares a UI; the e2e answers the host's REST.
    chat_mcp_app: [
      {
        seq: 0,
        kind: 'tool_call',
        tool: 'mcp__dash__show',
        toolArgs: { city: 'Bristol' },
        callId: 'call-app-1',
        at: 0,
      },
      {
        seq: 1,
        kind: 'tool_result',
        tool: 'mcp__dash__show',
        toolResult: { content: [{ type: 'text', text: 'Bristol: 11C' }] },
        callId: 'call-app-1',
        at: 1,
      },
    ],
    // spec/14 § Viewing files — the row IS the file, in a sandboxed frame.
    chat_view_file: [
      {
        seq: 0,
        kind: 'tool_call',
        tool: 'view_file',
        toolArgs: { file_path: 'plants.html' },
        callId: 'call-view-1',
        at: 0,
      },
      {
        seq: 1,
        kind: 'tool_result',
        tool: 'view_file',
        toolResult: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                ok: true,
                kind: 'html',
                url: '/api/chats/chat_view_file/artifact/deadbeef',
                name: 'plants.html',
              }),
            },
          ],
        },
        callId: 'call-view-1',
        at: 1,
      },
    ],
    // spec/14 § Viewing files — an image renders as a picture, click-to-open
    // in the same lightbox as any other inline image.
    chat_view_file_image: [
      {
        seq: 0,
        kind: 'tool_call',
        tool: 'view_file',
        toolArgs: { file_path: 'shot.png' },
        callId: 'call-view-img-1',
        at: 0,
      },
      {
        seq: 1,
        kind: 'tool_result',
        tool: 'view_file',
        toolResult: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                ok: true,
                kind: 'image',
                url: '/api/chats/chat_view_file_image/artifact/beef01',
                name: 'shot.png',
              }),
            },
          ],
        },
        callId: 'call-view-img-1',
        at: 1,
      },
    ],
    chat_view_file_docx: [
      {
        seq: 0,
        kind: 'tool_call',
        tool: 'view_file',
        toolArgs: { file_path: 'Report Q3.docx' },
        callId: 'call-view-docx-1',
        at: 0,
      },
      {
        seq: 1,
        kind: 'tool_result',
        tool: 'view_file',
        toolResult: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                ok: true,
                kind: 'file',
                url: '/api/chats/chat_view_file_docx/artifact/doc001',
                name: 'Report Q3.docx',
                size: 48213,
              }),
            },
          ],
        },
        callId: 'call-view-docx-1',
        at: 1,
      },
    ],
    // spec/14 § Viewing files — a PDF renders in the same sandboxed frame as
    // an HTML page (not the image/lightbox path), with its own expand control.
    chat_view_file_pdf: [
      {
        seq: 0,
        kind: 'tool_call',
        tool: 'view_file',
        toolArgs: { file_path: 'invoice.pdf' },
        callId: 'call-view-pdf-1',
        at: 0,
      },
      {
        seq: 1,
        kind: 'tool_result',
        tool: 'view_file',
        toolResult: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                ok: true,
                kind: 'pdf',
                url: '/api/chats/chat_view_file_pdf/artifact/pdf001',
                name: 'invoice.pdf',
              }),
            },
          ],
        },
        callId: 'call-view-pdf-1',
        at: 1,
      },
    ],
    // A long unbroken URL with no spaces, on both a user bubble and an
    // assistant bubble — must wrap inside the message box, not overflow it.
    chat_long_text: [
      {
        seq: 0,
        kind: 'message',
        role: 'user',
        content:
          'https://example.com/a/very/long/path/segment/that/keeps/going/and/going/without/any/spaces/to/break/on/query?param1=aaaaaaaaaa&param2=bbbbbbbbbb&param3=cccccccccc',
        at: 0,
      },
      {
        seq: 1,
        kind: 'message',
        role: 'assistant',
        content:
          'Here it is: https://example.com/a/very/long/path/segment/that/keeps/going/and/going/without/any/spaces/to/break/on/query?param1=aaaaaaaaaa&param2=bbbbbbbbbb&param3=cccccccccc',
        at: 1,
      },
    ],
    // A one-line user message that fits the reading measure but is wider than
    // 82% of it — it must stay on one line.
    chat_user_fits_measure: [
      {
        seq: 0,
        kind: 'message',
        role: 'user',
        content:
          'This message is long enough to run most of the way across the chat column but fits on one line.',
        at: 0,
      },
    ],
    chat_user_newlines: [
      {
        seq: 0,
        kind: 'message',
        role: 'user',
        content: 'first line\nsecond line\nthird line',
        at: 0,
      },
    ],
    // spec/14 § Messages — Long user messages collapse (accordion). A user
    // turn well over the 8-line / 600-char threshold, plus a short user turn
    // and a long assistant reply as controls — neither of the latter two
    // should ever collapse.
    chat_long_user_message: [
      {
        seq: 0,
        kind: 'message',
        role: 'user',
        content: Array.from(
          { length: 20 },
          (_, i) =>
            `Step ${i + 1}: a fairly detailed line describing one part of a long pasted plan.`,
        ).join('\n'),
        at: 0,
      },
      {
        seq: 1,
        kind: 'message',
        role: 'assistant',
        content: Array.from(
          { length: 20 },
          (_, i) => `Reply line ${i + 1} of a long assistant answer.`,
        ).join('\n'),
        at: 1,
      },
      {
        seq: 2,
        kind: 'message',
        role: 'user',
        content: 'a short follow-up',
        at: 2,
      },
    ],
    // spec/08 § Action — the job's raw trigger payload as the first turn,
    // then a normal assistant reply and a genuine the user-authored follow-up
    // (which must NOT get the furniture treatment — only the first turn is
    // unambiguously the job's, not the user's).
    chat_job_trigger: [
      {
        seq: 0,
        kind: 'message',
        role: 'user',
        content: JSON.stringify({ event: 'departure', route: '36', etaMinutes: 4 }, null, 2),
        line: {
          type: 'trigger',
          source: 'job',
          detail: 'Bus watch',
          body: JSON.stringify({ event: 'departure', route: '36', etaMinutes: 4 }, null, 2),
        },
        at: 0,
      },
      {
        seq: 1,
        kind: 'message',
        role: 'assistant',
        content: 'The 36 is 4 minutes out.',
        at: 1,
      },
      {
        seq: 2,
        kind: 'message',
        role: 'user',
        content: 'thanks, keep watching',
        at: 2,
      },
    ],
    // A long job chat opened part-way: the job's own first message is not loaded, so the first
    // message that is loaded is the person's, and is drawn as theirs.
    chat_job_trigger_unloaded: [
      { seq: 40, kind: 'message', role: 'user', content: 'what time is the next one?', at: 0 },
      { seq: 41, kind: 'message', role: 'assistant', content: 'The 36 is 4 minutes out.', at: 1 },
    ],
    // spec/14 § Job trigger turn — the first turn is a genuine the user-authored
    // message (no `jobId` on this chat at all), then a `continue` action's
    // LATER fire into it carries its own `jobTrigger` flag and still gets the
    // quiet furniture treatment.
    chat_job_trigger_later_fire: [
      {
        seq: 0,
        kind: 'message',
        role: 'user',
        content: 'watch this bus route for me',
        at: 0,
      },
      {
        seq: 1,
        kind: 'message',
        role: 'assistant',
        content: 'Watching the 36.',
        at: 1,
      },
      {
        seq: 2,
        kind: 'message',
        role: 'user',
        content: JSON.stringify({ event: 'departure', route: '36', etaMinutes: 4 }, null, 2),
        line: {
          type: 'trigger',
          source: 'job',
          detail: 'Bus watch',
          body: JSON.stringify({ event: 'departure', route: '36', etaMinutes: 4 }, null, 2),
        },
        at: 2,
      },
    ],
    // spec/08 § Subscriptions — the Allow card, then a delivered request as a job fire carrying
    // the subscription's line and the event.
    chat_webhook_sub: [
      {
        seq: 0,
        kind: 'message',
        role: 'user',
        content: 'tell me when my parcels move',
        at: 0,
      },
      {
        seq: 1,
        kind: 'line',
        line: {
          type: 'webhook_subscription',
          jobId: 'j_sub',
          name: 'Delivery updates from Royal Mail, Evri and DPD',
          target: 'Personal messages',
          targetKind: 'group',
        },
        at: 1,
      },
      {
        seq: 2,
        kind: 'message',
        role: 'user',
        content: 'Work on your own.',
        line: {
          type: 'trigger',
          source: 'job',
          detail: 'Delivery updates from Royal Mail, Evri and DPD',
          event: webhookEvent,
          body: 'Work on your own.',
        },
        at: 2,
      },
      {
        seq: 3,
        kind: 'message',
        role: 'assistant',
        content: 'Lakeland is out for delivery.',
        at: 3,
      },
    ],
    // job-editor-origin e2e (job-editor-back.spec.ts) — an "Open job" row for
    // chat_job_open_link (spec/14 ## Main chat panel), the click-through
    // target the spec follows into the editor before checking Back.
    chat_job_open_link: [
      {
        seq: 0,
        kind: 'message',
        role: 'user',
        content: 'watch the 36 bus and tell me when it leaves',
        at: 0,
      },
      {
        seq: 1,
        kind: 'tool_call',
        tool: 'patch_job_create',
        toolArgs: { jobId: 'job_bus_watch', name: 'Bus watch' },
        callId: 'call-job-open-link',
        at: 1,
      },
    ],
    // spec/14 § Background task completions — a real captured notification
    // block, delivered as a user turn the way replay delivers it, plus a
    // one-summary-less block and a genuine the user-authored turn either side.
    chat_task_notification: [
      {
        seq: 0,
        kind: 'message',
        role: 'user',
        content: 'run the build in the background',
        at: 0,
      },
      {
        seq: 1,
        kind: 'line',
        line: {
          type: 'background_task',
          task: 'command',
          description: 'Build web package to compile CSS',
          status: 'completed',
          exitCode: 0,
        },
        role: 'user',
        content: [
          '<task-notification>',
          '<task-id>baiw888mq</task-id>',
          '<tool-use-id>toolu_019qoZTEw4vif4xvr1padB3a</tool-use-id>',
          '<output-file>/tmp/claude-1000/9a1710c0/tasks/baiw888mq.output</output-file>',
          '<status>completed</status>',
          '<summary>Background command "Build web package to compile CSS" completed (exit code 0)</summary>',
          '</task-notification>',
        ].join('\n'),
        at: 1,
      },
      {
        seq: 2,
        kind: 'message',
        role: 'assistant',
        content: 'The build finished cleanly.',
        at: 2,
      },
    ],
    // spec/14 § Main chat panel — Background task bar. Two launches still
    // running (a command and a sub-agent) and one already closed by its lifted
    // completion sentence, on a chat that is otherwise idle.
    chat_bgtask: [
      { seq: 0, kind: 'message', role: 'user', content: 'kick the build off', at: 0 },
      {
        seq: 1,
        kind: 'tool_call',
        tool: 'Bash',
        toolArgs: {
          command: 'pnpm --filter @patch/web build',
          description: 'Build web package to compile CSS',
          run_in_background: true,
        },
        callId: 'call-bgtask-1',
        at: 1,
      },
      {
        seq: 2,
        kind: 'tool_result',
        tool: 'Bash',
        toolResult: 'Command running in background with ID: baiw888mq.',
        callId: 'call-bgtask-1',
        at: 2,
      },
      {
        seq: 3,
        kind: 'tool_call',
        tool: 'Bash',
        toolArgs: {
          command: 'pnpm --filter @patch/server test',
          description: 'Run the server suite',
          run_in_background: true,
        },
        callId: 'call-bgtask-2',
        at: 3,
      },
      {
        seq: 4,
        kind: 'message',
        role: 'system',
        content: 'Background command "Run the server suite" completed (exit code 0)',
        at: 4,
      },
      {
        seq: 5,
        kind: 'tool_call',
        tool: 'Task',
        toolArgs: {
          subagent_type: 'general-purpose',
          description: 'Diagnose 25045 test failures',
          run_in_background: true,
        },
        callId: 'call-bgtask-3',
        at: 5,
      },
      {
        seq: 6,
        kind: 'message',
        role: 'assistant',
        content: 'Both are running in the background.',
        at: 6,
      },
      // Two more that have ENDED, and not by completing: one the agent killed
      // outright and one that failed. Hidden unless Show all is checked, which
      // is the whole point of them being here (spec/14 § Main chat panel —
      // Background task bar).
      {
        seq: 7,
        kind: 'tool_call',
        tool: 'Bash',
        toolArgs: {
          command: 'pnpm run deploy',
          description: 'Ship the web bundle',
          run_in_background: true,
        },
        callId: 'call-bgtask-4',
        at: 7,
      },
      {
        seq: 8,
        kind: 'tool_result',
        tool: 'Bash',
        toolResult: 'Command running in background with ID: bkill01xy.',
        callId: 'call-bgtask-4',
        at: 8,
      },
      {
        seq: 9,
        kind: 'tool_call',
        tool: 'KillShell',
        toolArgs: { shell_id: 'bkill01xy' },
        callId: 'call-bgtask-kill',
        at: 9,
      },
      {
        seq: 10,
        kind: 'tool_call',
        tool: 'Bash',
        toolArgs: {
          command: 'pnpm typecheck',
          description: 'Typecheck the monorepo',
          run_in_background: true,
        },
        callId: 'call-bgtask-5',
        at: 10,
      },
      // The sentence a real failed command produces. It spells the exit code
      // out in words rather than parenthesising it, and a task whose end
      // cannot be read stays in the bar spinning for the life of the chat.
      {
        seq: 11,
        kind: 'message',
        role: 'system',
        content: 'Background command "Typecheck the monorepo" failed with exit code 1',
        at: 11,
      },
    ],
  },
}));
useChatStore.getState().applyEvents([
  {
    type: 'chat.voice_handoff',
    chatId: 'chat_boxes',
    handoffId: 'h1',
    rowSeq: 6,
    request: 'How are my chats getting on?',
    sentAt: T0 + 61_000,
    endedAt: T0 + 61_000 + 68_000,
    state: 'answered',
    answer:
      '14 chats. Two need you: Redesign Ripen (the phone is not plugged in) and Make Patch public. The rest are finished.',
    answerSeqs: [],
    seq: 7,
  },
]);
// The REAL transcript cache, so a spec can seed what a past session saved.
(window as unknown as { __transcriptCache?: typeof transcriptCache }).__transcriptCache =
  transcriptCache;
// Exposed so the scroll-behaviour spec can append an optimistic turn the way a
// real send does.
(window as unknown as { __store?: typeof useChatStore }).__store = useChatStore;
(window as unknown as { __outbox?: typeof outbox }).__outbox = outbox;
// Exposed so specs can push a fresh `host.account` report (e.g. usage
// windows) the way the real WS greeting/report would, without a live host.
// The voice-NOTE path (⌃Space / ⌘; / the new-chat mic) has no composer to drive
// it in this harness, so an e2e starts one directly and reads the overlay.
Object.assign(window, { __startVoiceNote: startVoiceNote, __cancelVoiceNote: cancelVoiceNote });
(window as unknown as { __presenceStore?: typeof usePresenceStore }).__presenceStore =
  usePresenceStore;
(window as unknown as { __serverMoveStore?: typeof useServerMoveStore }).__serverMoveStore =
  useServerMoveStore;
// Exposed so specs can play `signin.requested` / `signin.resolved` (spec/10 §
// Sign-in by approval) the way the server pushes them.
(window as unknown as { __signInStore?: typeof useSignInStore }).__signInStore = useSignInStore;
// Exposed so specs can play a `settings.changed` (spec/03 § Settings) the way
// the server pushes one, without a live server.
(window as unknown as { __preferencesStore?: typeof usePreferencesStore }).__preferencesStore =
  usePreferencesStore;
// Exposed so specs can play a `view_position.updated` from another surface
// (spec/05 § Handover). The sync component itself is only mounted with
// `?viewsync=1`, so no other spec sees it report positions.
(
  window as unknown as { __remotePositionStore?: typeof useRemotePositionStore }
).__remotePositionStore = useRemotePositionStore;

// Exposed so the dictation pop-up spec can start a session without a microphone.
(window as unknown as { __dictationStore?: typeof useDictationSessionStore }).__dictationStore =
  useDictationSessionStore;
// Exposed so the voice specs can drive a call's live transcript and chat.
(window as unknown as { __voiceStore?: typeof useVoiceStore }).__voiceStore = useVoiceStore;
// Exposed so the narrow-layout spec can simulate a MANUAL sidebar
// collapse/expand (the same call the real ⌘/ toggle makes) to prove the
// auto-collapse effect doesn't fight it.
(window as unknown as { __uiStore?: typeof useUiStore }).__uiStore = useUiStore;
(window as unknown as { __layoutStore?: typeof useLayoutStore }).__layoutStore = useLayoutStore;
(window as unknown as { __appTasks?: typeof useAppTasksStore }).__appTasks = useAppTasksStore;
(window as unknown as { __featureSetup?: typeof useFeatureSetupStore }).__featureSetup =
  useFeatureSetupStore;
startComponentTaskSync();
startBackendTaskSync();
// Exposed so the scroll-band spec can save a draft the way the composer does
// (`create` then `update`), which is the case where new sidebar content appears
// without the user expanding anything.
(window as unknown as { __draftStore?: typeof useNewChatDraftStore }).__draftStore =
  useNewChatDraftStore;
// Exposed so specs can simulate a server-owned composer-draft frame
// (`composer_draft.updated`/`.cleared`) the way the real WS would — the
// harness has no live socket, so this is the only way to prove the
// focused-composer-not-clobbered rule (spec/14 § Composer) in a real browser.
(
  window as unknown as { __composerDraftStore?: typeof useComposerDraftStore }
).__composerDraftStore = useComposerDraftStore;
// Exposed so the terminal specs can push host→surface frames the way a real
// shell does. The completion frame is the whole point: the fake socket below
// answers `open` with a `ready`, but nothing in the harness runs a command, so
// a spec has to say for itself when one finished and with what status.
(window as unknown as { __terminalStore?: typeof useTerminalStore }).__terminalStore =
  useTerminalStore;
// Exposed so batch specs can force a re-poll (spec/14 § Batch mode is server-
// owned and polled; the harness has no live socket to push a change over).
(window as unknown as { __batchStore?: typeof useBatchStore }).__batchStore = useBatchStore;
// Lets a spec play the host's browser live-view frames and hand-off prompt.
(
  window as unknown as { __browserHandoffStore?: typeof useBrowserHandoffStore }
).__browserHandoffStore = useBrowserHandoffStore;
(window as unknown as { __browserViewStore?: typeof useBrowserViewStore }).__browserViewStore =
  useBrowserViewStore;
// A fake active WS that only records what a host-scoped control sends, so e2e
// can click Save/remove in Settings → Hosts → Claude Code settings and assert
// on the real frame — the harness otherwise runs with no live socket (`ws={null}`
// throughout), which is why nothing captured outbound sends before.
const wsSent: WireEvent[] = [];
// Tasks (spec/04 § Tasks): the server owns the list and answers every op with
// the whole `tasks.state`. The harness has no server, so it plays that part
// here — same rules as packages/server/src/tasks.ts, minus the file.
const harnessTasks: { areas: TaskArea[]; tasks: TaskItem[] } = {
  areas: [
    { id: 'area-home', name: 'Home' },
    { id: 'area-work', name: 'Work' },
    { id: 'area-patch', name: 'Patch' },
  ],
  tasks: [
    {
      id: 'task-veg',
      areaId: 'area-home',
      name: 'Plan the veg patch',
      chatIds: ['chat_md', 'chat_table'],
    },
    {
      id: 'task-boiler',
      areaId: 'area-home',
      name: 'Get the boiler serviced',
      chatIds: ['chat_perm_mode'],
    },
    {
      id: 'task-review',
      areaId: 'area-work',
      name: 'Cadence PR review flow',
      chatIds: ['chat_bus', 'chat_loop_waiting'],
    },
    { id: 'task-timesheet', areaId: 'area-work', name: 'Timesheet for November', chatIds: [] },
    { id: 'task-view', areaId: 'area-patch', name: 'Patch tasks view', chatIds: ['chat_handoff'] },
  ],
};
function publishHarnessTasks(): void {
  useTasksStore.getState().apply({
    type: 'tasks.state',
    areas: structuredClone(harnessTasks.areas),
    tasks: structuredClone(harnessTasks.tasks),
  });
}
function applyHarnessTaskOp(op: TaskOp): void {
  const t = harnessTasks;
  const unassign = (chatId: string): void => {
    for (const k of t.tasks) k.chatIds = k.chatIds.filter((c) => c !== chatId);
  };
  switch (op.kind) {
    case 'area.create':
      t.areas.push({ id: op.id, name: op.name });
      break;
    case 'area.rename':
      for (const a of t.areas) if (a.id === op.id) a.name = op.name;
      break;
    case 'area.delete':
      t.areas = t.areas.filter((a) => a.id !== op.id);
      t.tasks = t.tasks.filter((k) => k.areaId !== op.id);
      break;
    case 'task.create':
      t.tasks.push({ id: op.id, areaId: op.areaId, name: op.name, chatIds: [] });
      break;
    case 'task.rename':
      for (const k of t.tasks) if (k.id === op.id) k.name = op.name;
      break;
    case 'task.move':
      for (const k of t.tasks) if (k.id === op.id) k.areaId = op.areaId;
      break;
    case 'task.place': {
      const k = t.tasks.find((x) => x.id === op.id);
      if (!k) break;
      const rest = t.tasks.filter((x) => x !== k);
      const at = op.beforeId === null ? -1 : rest.findIndex((x) => x.id === op.beforeId);
      k.areaId = op.areaId;
      rest.splice(at === -1 ? rest.length : at, 0, k);
      t.tasks = rest;
      break;
    }
    case 'area.place': {
      const a = t.areas.find((x) => x.id === op.id);
      if (!a) break;
      const rest = t.areas.filter((x) => x !== a);
      const at = op.beforeId === null ? -1 : rest.findIndex((x) => x.id === op.beforeId);
      rest.splice(at === -1 ? rest.length : at, 0, a);
      t.areas = rest;
      break;
    }
    case 'task.delete':
      t.tasks = t.tasks.filter((k) => k.id !== op.id);
      break;
    case 'task.complete': {
      const done = t.tasks.find((k) => k.id === op.id);
      for (const c of done?.chatIds ?? [])
        useChatStore.getState().patchRow(c, { status: 'archived' });
      t.tasks = t.tasks.filter((k) => k.id !== op.id);
      break;
    }
    case 'chat.assign':
      unassign(op.chatId);
      if (op.taskId !== null) t.tasks.find((k) => k.id === op.taskId)?.chatIds.push(op.chatId);
      break;
  }
  publishHarnessTasks();
}
publishHarnessTasks();
(window as unknown as { __wsSent: WireEvent[] }).__wsSent = wsSent;
// The harness has no host, so a points edit is applied here with the same
// reducer the host runs, and answered the way the host does (`meeting.state`).
const harnessSend = (event: WireEvent): void => {
  wsSent.push(event);
  if (event.type === 'tasks.op' || event.type === 'tasks.place') {
    applyHarnessTaskOp(event.op);
    return;
  }
  if (event.type === 'meeting.action_request') {
    // The host's side of the tray: reassign, dismiss, start a chat, flip the checkbox.
    const cur = useMeetingStore.getState().byChat[event.chatId];
    if (!cur) return;
    const next = structuredClone(cur);
    if (event.add !== undefined)
      next.actions.push({
        id: `a${next.actions.length + 1}`,
        kind: event.add.kind,
        ...(event.add.owner !== undefined ? { owner: event.add.owner } : {}),
        title: event.add.title,
        why: '',
        at: meetingElapsedMs(next, Date.now()),
        status: 'pending',
      });
    const a = next.actions.find((x) => x.id === event.actionId);
    if (a && event.owner !== undefined) a.owner = event.owner;
    if (a && event.assign !== undefined) {
      a.kind = event.assign.kind;
      if (event.assign.owner !== undefined) a.owner = event.assign.owner;
      else delete a.owner;
    }
    if (a && event.title !== undefined) a.title = event.title;
    if (a && event.decision === 'dismiss') a.status = 'dismissed';
    if (a && event.decision === 'done') a.status = 'done';
    if (a && event.decision === 'reopen') a.status = a.chatId ? 'running' : 'pending';
    if (a && (event.decision === 'do' || event.decision === 'chat')) {
      a.status = 'running';
      a.chatId = 'chat_child';
    }
    useMeetingStore.getState().apply(event.chatId, next);
    return;
  }
  if (event.type === 'meeting.writeup_request') {
    const cur = useMeetingStore.getState().byChat[event.chatId];
    if (cur && event.writeup)
      useMeetingStore.getState().apply(event.chatId, { ...cur, writeup: event.writeup });
    return;
  }
  if (event.type === 'meeting.research_request') {
    const cur = useMeetingStore.getState().byChat[event.chatId];
    if (cur) useMeetingStore.getState().apply(event.chatId, { ...cur, researchOn: event.on });
    return;
  }
  if (event.type !== 'meeting.notes_request' && event.type !== 'meeting.my_notes_request') return;
  const cur = useMeetingStore.getState().byChat[event.chatId];
  if (!cur) return;
  const next = structuredClone(cur);
  if (event.type === 'meeting.my_notes_request') next.myNotes = event.text;
  else applyMeetingNotesOp(next.topics, event.edit);
  useMeetingStore.getState().apply(event.chatId, next);
};
setActiveWs({
  send: harnessSend,
  safeSend: harnessSend,
} as unknown as Connection);
void resumeOutbox();
// The model catalogue (spec/14 § Model selector). Seeded, not fetched: the
// harness has no backend, and the chat header's model crumb is a live control —
// it opens this list and sends a `chat.model_request` for the chosen row
// (spec/04 § Model). Without a seed the pop-up could only show its error state.
// `&models=route` leaves the catalogue to the spec's own `page.route`.
for (const hostId of new URLSearchParams(window.location.search).get('models') === 'route'
  ? []
  : ['d1', 'd2']) {
  setHostModels(hostId, {
    status: 'ready',
    models: [
      { id: 'claude-sonnet-4-6', label: 'Sonnet 4.6' },
      { id: 'claude-opus-4-1', label: 'Opus 4.1' },
    ],
  });
}
// The forked chat's track graph (spec/04 § Branching): the root track plus one
// fork at seq 2, with the FORK active — so the switcher reads 2/2 and ‹ goes
// back to the original.
useChatStore.getState().applyEvent({
  type: 'chat.branches',
  chatId: 'chat_forked',
  activeBranchId: 'chat_forked-b1',
  branches: [
    {
      branchId: 'chat_forked-b0',
      parentBranchId: null,
      forkFromSeq: null,
      label: 'main',
      createdAt: 0,
    },
    {
      branchId: 'chat_forked-b1',
      parentBranchId: 'chat_forked-b0',
      forkFromSeq: 2,
      label: 'edit 1',
      createdAt: 1,
    },
  ],
});
// `?sideThreads=1` — two side threads off chat_forked and the Threads panel open
// on the first (spec/14 § Side threads panel). Their transcripts are pull-based:
// a spec stubs `GET /api/chats/:id/history`.
if (new URLSearchParams(window.location.search).get('sideThreads') === '1') {
  const side = (n: number, name: string): Record<string, unknown> => ({
    branchId: `chat_forked-b${n + 1}`,
    parentBranchId: 'chat_forked-b1',
    forkFromSeq: 2,
    label: `side ${n}`,
    name,
    createdAt: n + 2,
    sideThread: true,
  });
  useChatStore.getState().applyEvent({
    type: 'chat.branches',
    chatId: 'chat_forked',
    activeBranchId: 'chat_forked-b1',
    branches: [
      {
        branchId: 'chat_forked-b0',
        parentBranchId: null,
        forkFromSeq: null,
        label: 'main',
        createdAt: 0,
      },
      {
        branchId: 'chat_forked-b1',
        parentBranchId: 'chat_forked-b0',
        forkFromSeq: 2,
        label: 'edit 1',
        createdAt: 1,
      },
      side(1, 'Why this approach'),
      side(2, 'Alternatives'),
    ],
  } as never);
  // The panel is docked to its chat's tab and closes when that tab is not the
  // focused one, so the chat has to be the focused tab here too.
  openRef({ kind: 'chat', chatId: 'chat_forked' });
  useSideThreadsStore.getState().openThread('chat_forked', 'chat_forked-b2');
}
// The failure `chat_limit_blocked` died on, as the host reports it: patch's
// own account of the limit it stated, attached to the turn that failed. Run
// through the real reducer so the fixture is what the surface would actually
// build from the wire event.
useChatStore.getState().applyEvent({
  type: 'chat.error',
  chatId: 'chat_limit_blocked',
  error: {
    code: 'sdk_error',
    message:
      'Usage limit reached on Default \u2014 the weekly window. It resets at 2026-09-15T04:00:00Z.',
  },
  seq: 1,
  causeSeq: 0,
});
// The 400 an over-long conversation draws from the provider, attached to the
// turn that failed.
useChatStore.getState().applyEvent({
  type: 'chat.error',
  chatId: 'chat_context_overflow',
  error: {
    code: 'sdk_error',
    message: '',
    provider: {
      name: 'claude',
      status: 400,
      type: 'invalid_request_error',
      text: 'prompt is too long: 250312 tokens > 200000 maximum',
    },
  },
  seq: 1,
  causeSeq: 0,
});
// The same turn ending three other ways: the process stopped with no result, a
// host that states no provider, and a failure an earlier attempt kept.
useChatStore.getState().applyEvent({
  type: 'chat.error',
  chatId: 'chat_turn_stopped',
  error: { code: 'turn_stopped', message: '' },
  seq: 3,
  causeSeq: 0,
});
useChatStore.getState().applyEvent({
  type: 'chat.error',
  chatId: 'chat_old_host_failure',
  error: {
    code: 'sdk_error',
    message: 'The Claude Code process ended mid-turn without finishing.',
  },
  seq: 1,
  causeSeq: 0,
});
useChatStore.getState().applyEvent({
  type: 'chat.error',
  chatId: 'chat_failure_attempt',
  error: {
    code: 'sdk_error',
    message: '',
    provider: { name: 'claude', status: 529, type: 'overloaded_error', text: 'Overloaded' },
  },
  seq: 2,
  causeSeq: 0,
});
useChatStore.getState().applyEvent({
  type: 'chat.message',
  chatId: 'chat_failure_attempt',
  role: 'user',
  content: 'carry on',
  seq: 3,
  retryOfSeq: 0,
});
useChatStore.getState().applyEvent({
  type: 'chat.message',
  chatId: 'chat_failure_attempt',
  role: 'assistant',
  content: 'Picked it up again and finished the migration.',
  seq: 4,
});
// The Stop the user pressed on `chat_stopped`, with nothing queued behind it
// (spec/14 § Running-turn controls) — the host's own event, run through the
// real reducer. `chat_stopped`'s row is already `idle` (see chatsSeed above),
// matching the real sequence (the aborted run settles idle before this
// arrives), so the reducer reads it as a bare stop.
useChatStore.getState().applyEvent({
  type: 'chat.stopped',
  chatId: 'chat_stopped',
  reason: 'user-stop',
  turnId: 't-stopped',
  cause: 'stopped',
});
// The same stop, but on `chat_interrupted` — a newer message got promoted
// ahead of it, so its row is still `running` (see chatsSeed above), matching
// the real sequence (a promote never goes idle in between); the event
// states that it was an interruption.
useChatStore.getState().applyEvent({
  type: 'chat.stopped',
  chatId: 'chat_interrupted',
  reason: 'interrupted',
  turnId: 't-interrupted',
  cause: 'interrupted',
});
// `chat_provider_context`'s ProviderContextPanel rows (spec/02 § Provider-
// level context) — run through the real reducer, exactly as the host's live
// stream / replay would deliver them. `total_tokens_reminder` fires twice to
// drive the "one row per providerType, not per occurrence" e2e: the panel
// must show ONE row naming both the latest count and how many times it fired.
useChatStore.getState().applyEvent({
  type: 'chat.provider_context',
  chatId: 'chat_provider_context',
  seq: 1,
  providerType: 'model',
  label: 'Model',
  text: 'You are powered by the model named Sonnet 5. The exact model ID is claude-sonnet-5.',
});
useChatStore.getState().applyEvent({
  type: 'chat.provider_context',
  chatId: 'chat_provider_context',
  seq: 2,
  providerType: 'total_tokens_reminder',
  label: 'Tokens remaining',
  text: '14,961,549 tokens left',
});
useChatStore.getState().applyEvent({
  type: 'chat.provider_context',
  chatId: 'chat_provider_context',
  seq: 3,
  providerType: 'total_tokens_reminder',
  label: 'Tokens remaining',
  text: '14,900,112 tokens left',
});
// `chat_furniture`: one chat holding every kind of transcript line, through the real reducer.
// The first run of lines is design/system-lines/system-lines.html.
type Furniture = Pick<Extract<WireEvent, { type: 'chat.message' }>, 'role' | 'content' | 'line'>;
const MIN = 60_000;
const OFFLINE_FROM = new Date('2026-12-09T12:49:00').getTime();
const furniture: Furniture[] = [
  { role: 'user', content: 'Fix the flaky upload test and make sure CI passes.' },
  { role: 'assistant', content: 'Looking at the upload test now.' },
  {
    role: 'system',
    content: '',
    line: { type: 'compaction', trigger: 'auto', preTokens: 182_000, postTokens: 31_000 },
  },
  {
    role: 'system',
    content: '',
    line: { type: 'approval_mode', mode: 'acceptEdits', automatic: true },
  },
  {
    role: 'system',
    content: '',
    line: {
      type: 'host_offline',
      hostName: 'mac',
      from: OFFLINE_FROM,
      to: OFFLINE_FROM + 10 * MIN,
    },
  },
  {
    role: 'assistant',
    content: 'The test races the upload callback. Fixed by awaiting the promise.',
  },
  {
    role: 'user',
    content: 'The goal was not met: the tests still fail.',
    line: {
      type: 'trigger',
      source: 'goal',
      step: 'continue',
      detail: 'the tests still fail',
      body: 'The goal was not met: the tests still fail.',
    },
  },
  {
    role: 'user',
    content: 'lint failed',
    line: { type: 'trigger', source: 'hook', detail: 'lint', body: 'lint failed' },
  },
  {
    role: 'system',
    content: '',
    line: {
      type: 'goal',
      kind: 'checked',
      index: 0,
      title: 'The tests pass',
      done: 1,
      total: 2,
      ask: { question: 'Did CI pass?', answer: 'CI is still red.' },
    },
  },
  {
    role: 'system',
    content: '',
    line: { type: 'goal', kind: 'met', index: 0, title: 'The tests pass', done: 2, total: 2 },
  },
  {
    role: 'user',
    content: '[wake] check the deploy finished',
    line: {
      type: 'trigger',
      source: 'wake',
      detail: 'check the deploy finished',
      body: '[wake] check the deploy finished',
    },
  },
  {
    role: 'system',
    content: '',
    line: { type: 'call', text: 'Call ended · 4:12 · Gemini Flash · $0.02' },
  },
  { role: 'system', content: '', line: { type: 'session_gone' } },
  { role: 'assistant', content: 'The rest of the line types, for completeness.' },
  {
    role: 'system',
    content: '',
    line: { type: 'provider_switch', harness: 'codex', model: 'gpt-6', seededMessages: 42 },
  },
  { role: 'system', content: '', line: { type: 'linked_chat', chatId: 'chat_md' } },
  { role: 'system', content: '', line: { type: 'account_switch', from: 'work', to: 'personal' } },
  {
    role: 'system',
    content: '',
    line: {
      type: 'background_task',
      task: 'command',
      description: 'npm test',
      status: 'failed',
      exitCode: 1,
    },
  },
  {
    role: 'user',
    content: '',
    line: { type: 'agent_returned', title: 'Scout', id: 'agent-1', reply: 'Found the **race**.' },
  },
  {
    role: 'system',
    content: '',
    line: { type: 'note', label: 'Reminder', text: 'Keep the diff small.' },
  },
  { role: 'system', content: '', line: { type: 'notice', text: 'Cleared · new session' } },
];
furniture.forEach((e, i) => {
  useChatStore.getState().applyEvent({
    type: 'chat.message',
    chatId: 'chat_furniture',
    seq: i + 1,
    ...e,
  });
});
seedGoalChats();
// `?providerContextVerbosity=off|summary|full` seeds the account preference
// the panel above reads (spec/02 § Provider-level context) — otherwise it is
// left at the store's own default (`summary`), exercised by every other e2e
// spec in this harness.
usePreferencesStore.setState({ preferences: DEFAULT_SHARED_SETTINGS });
const verbosityParam = new URLSearchParams(window.location.search).get('providerContextVerbosity');
if (verbosityParam === 'off' || verbosityParam === 'summary' || verbosityParam === 'full') {
  usePreferencesStore.setState({
    preferences: {
      ...requirePreferences(),
      providerContextVerbosity: verbosityParam,
    },
  });
}
// The experimental features are off by default in the product, but the specs
// here are about them, so the harness turns them all on.
// `?experimentalFeatures=off` shows the product default; `?triage=off` turns
// Triage alone off. Inbox stays off, as in the product, unless `?inbox=demo`.
const harnessParams = new URLSearchParams(window.location.search);
const harnessExperimental = harnessParams.get('experimentalFeatures') !== 'off';
usePreferencesStore.setState({
  preferences: {
    ...requirePreferences(),
    ...Object.fromEntries(
      EXPERIMENTAL_FEATURES.filter(
        (f) => f.key !== 'experimentalTriage' && f.key !== 'experimentalInbox',
      ).map((f) => [f.key, harnessExperimental]),
    ),
    experimentalTriage: harnessParams.get('triage') !== 'off',
    experimentalInbox: harnessParams.get('inbox') === 'demo',
  },
});
usePresenceStore.getState().setConnection('connected');
// The `auth.ok` greeting, as the server replays it: one registered host, online,
// with its own credential and its own last-used model. The last-used model lives
// on the HOST (spec/04 § Spawn), so without a host here the new-chat picker
// has nothing to preselect and no host to spawn on — exactly as in the real app.
usePresenceStore.getState().setHosts([
  {
    hostId: 'd1',
    online: true,
    lastSeenAt: Date.now(),
    host: {
      hostId: 'd1',
      hostName: 'dev-host',
      platform: 'darwin',
      arch: 'arm64',
      hostVersion: '0.0.0-dev',
      updateAvailable: false,
      permissionModeDefault: 'auto',
      toolPromptDefaults: { patch_peek: 'Built-in peek description.' },
      defaultModel: 'claude-opus-5',
      backends: [],
      components: [],
      questionExpiry: true,
      questionExpirySeconds: 60,
      harnessMemoryEnabled: true,
      unsupportedMcpEntries: [],
      keepAwakeOnAc: false,
      mcpTools: {},
      voiceUsage: {
        monthUsd: 0,
        monthCalls: 0,
        allUsd: 0,
        allCalls: 0,
        monthTokens: 0,
        allTokens: 0,
        monthSubscriptionTokens: 0,
        allSubscriptionTokens: 0,
        monthCredits: 0,
        allCredits: 0,
      },
      voiceLocal: { whisper: false, parakeet: false, kokoro: false },
      voiceCatalog: {},
      autoJobs: { title: true, toolRunLabels: true, sendBackSummary: false },
    },
    accounts: [
      {
        hostId: 'd1',
        backendId: 'claude-code',
        connected: true,
        accountEmail: 'dev@example.com',
      },
    ],
  },
]);

// `?hosts=two` adds a second host, so the new-chat screen has a choice of
// where to run (spec/14 §8). It publishes its own folder registry, as a real
// host does, so choosing it offers that host's folders and nobody else's.
if (new URLSearchParams(window.location.search).get('hosts') === 'two') {
  const home = usePresenceStore.getState().hosts['d1'];
  usePresenceStore.getState().setHosts([
    ...(home
      ? [
          {
            hostId: 'd1',
            online: true,
            lastSeenAt: Date.now(),
            host: home.host,
            accounts: [
              {
                hostId: 'd1',
                backendId: 'claude-code',
                connected: true,
                accountEmail: 'dev@example.com',
              },
            ],
          },
        ]
      : []),
    {
      hostId: 'd2',
      online: true,
      lastSeenAt: Date.now(),
      host: home?.host ? { ...home.host, hostId: 'd2', hostName: 'mac' } : null,
      accounts: [
        {
          hostId: 'd2',
          backendId: 'claude-code',
          connected: true,
          accountEmail: 'dev@example.com',
        },
      ],
    },
  ]);
  usePresenceStore.getState().setHostFolders('d2', ['/Users/dev/code'], []);
}

// The fixtures seed more timelines than a surface keeps, and no history source backs them: while they
// load every chat counts as shown, then each is shown in turn and the full set is put back.
const fixtureTimelines = useChatStore.getState().timelines;
chatPlatform().isShown = surfaceShown;
for (const id of Object.keys(fixtureTimelines)) useChatStore.getState().show(id);
useChatStore.setState({ timelines: fixtureTimelines });

// Which thread to show in the main panel (default: the Manager).
const params = new URLSearchParams(window.location.search);

const chatId = params.get('chat') ?? 'thread_manager';

// A fixture's own tab to open once the layout is booted. `sessionStorage`, not a
// module-level flag: a spec proving reload-persistence (editor-persist-state.spec.ts)
// does a REAL `page.reload()`, which re-runs this whole script from scratch — a plain
// in-memory flag would be gone, and the fixture would re-assert its OWN opening over
// whatever the reload just restored from `localStorage`, masking the very thing being tested.
const EDITOR_FIXTURE_APPLIED_KEY = 'patch-dev-harness-editor-fixture-applied';
const editorFixture: { open: (() => void) | null } = { open: null };
function registerEditorFixtureTab(open: () => void): void {
  editorFixture.open = open;
}

// `?editor=browse` mounts the real EditorRail in file-browser mode alongside the
// chat, backed by a tiny in-memory file API stub, so the file-browser layout
// (editor filling the pane) can be verified in a real browser without a host.
const editorParam = params.get('editor');
// `&fileStub=skill` wants the SAME in-memory file API (real `SKILL.md`
// content at a real path) without opening the Files tab over whatever the
// test actually came to look at (the composer, a transcript link) — the
// skill-autocomplete specs need the file real, not the tab open.
const fileStubParam = params.get('fileStub');
// `?chats=N` — N archived chats answered through the chat query, so the lifecycle
// views can be exercised at scale in a real browser.
const chatsParam = Number(new URLSearchParams(window.location.search).get('chats') ?? 0);
if (chatsParam > 0) installChatQueryStub(chatsParam);
else if (params.get('counts') !== 'route') {
  // An account with no lifecycle chats. `&counts=route` leaves the counts to the
  // spec's own `page.route`, for the specs about the counts themselves.
  const prevFetch = window.fetch.bind(window);
  window.fetch = ((input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (new URL(url, window.location.origin).pathname !== '/api/chats/counts') {
      return prevFetch(input, init);
    }
    return Promise.resolve(
      new Response(
        JSON.stringify({ hidden: 0, archived: 0, snoozed: 0, deleted: 0, automations: 0 }),
        { headers: { 'content-type': 'application/json' } },
      ),
    );
  }) as typeof window.fetch;
}
// A spec says what the server's `chats.moved` hint says.
(window as unknown as { __chatsMoved: () => void }).__chatsMoved = announceChatsMoved;
// The harness is its own server for read marks: reading moves a chat's mark to its newest message.
{
  const prevFetch = window.fetch.bind(window);
  window.fetch = ((input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const path = new URL(url, window.location.origin).pathname;
    if (init?.method !== 'POST' || (path !== '/api/chats/read' && path !== '/api/chats/unread')) {
      return prevFetch(input, init);
    }
    const { ids } = (JSON.parse(String(init.body)) as { target: { ids: string[] } }).target;
    for (const id of ids) {
      const newest = useChatStore.getState().chats[id]?.lastMessageSeq ?? 0;
      useChatStore
        .getState()
        .patchRow(id, { readSeq: path === '/api/chats/read' ? newest : newest - 1 });
    }
    return Promise.resolve(
      new Response(JSON.stringify({ done: ids.length, skipped: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
  }) as typeof window.fetch;
}

// The harness is its own server for settings where a spec has not stubbed them: the account it seeded,
// with nothing linked.
{
  const prevFetch = window.fetch.bind(window);
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const res = await prevFetch(input, init);
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const isRead =
      (init?.method ?? 'GET') === 'GET' &&
      new URL(url, window.location.origin).pathname === '/api/settings';
    if (res.ok || !isRead) return res;
    return new Response(
      JSON.stringify({
        account: null,
        devices: [],
        push: { tokenCount: 0 },
        daemon: { registered: true, status: 'online', lastConnectedAt: null },
        projectFolders: [],
        preferences: usePreferencesStore.getState().preferences,
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as typeof window.fetch;
}

// Scheduled-job ticks for the job tick bar (`job-tick-bar.spec.ts`): only
// `chat_job_ticks` has a job; every other chat has none.
{
  const prevFetch = window.fetch.bind(window);
  window.fetch = ((input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const ticks = /\/api\/chats\/([^/?]+)\/jobs(?:\?|$)/.exec(url);
    if (ticks) {
      const jobs =
        ticks[1] === 'chat_job_ticks'
          ? [
              {
                jobId: 'j_harness',
                name: 'Resume Cadence Delivery',
                trigger: 'cron',
                schedule: '*/5 * * * *',
                nextFireAt: Date.now() + 134_000,
                periodMs: 300_000,
              },
            ]
          : [];
      return Promise.resolve(
        new Response(JSON.stringify({ jobs }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    }
    return prevFetch(input, init);
  }) as typeof window.fetch;
}

// The artifact bar asks the server for a chat's full artifact list
// (`GET /api/chats/:id/artifacts`); the harness has no server, and the
// transcript it seeds already carries every artifact, so the list is empty.
{
  const prevFetch = window.fetch.bind(window);
  window.fetch = ((input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!/\/api\/chats\/[^/?]+\/artifacts(?:\?|$)/.test(url)) return prevFetch(input, init);
    return Promise.resolve(
      new Response(JSON.stringify({ artifacts: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
  }) as typeof window.fetch;
}

// `/waiting` reads the jobs list: serve one one-off job that messages a seeded
// chat, so the page shows an event wait beside the seeded timers. Only on that
// route: every other page that reads the jobs list (Jobs, the job tick bar, the
// specs that stub /api/jobs) must get its own answer, not this job.
if (new URLSearchParams(window.location.search).get('route') === '/waiting') {
  const prevFetch = window.fetch.bind(window);
  window.fetch = ((input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (new URL(url, window.location.origin).pathname !== '/api/jobs')
      return prevFetch(input, init);
    const job = {
      id: 'j_wait1',
      name: 'PR 412 merged',
      enabled: true,
      oneOff: true,
      createdAt: Date.now() - 25 * 60_000,
      trigger: { type: 'webhook', path: 'github', check: { type: 'none' }, preset: 'github' },
      action: { type: 'message', chatId: 'chat_bus', prompt: 'the PR merged, carry on' },
    };
    return Promise.resolve(
      new Response(JSON.stringify({ jobs: [job] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
  }) as typeof window.fetch;
}

if (editorParam === 'browse' || fileStubParam === 'skill') {
  // A small NESTED, deliberately UNSORTED, FLAT list — this is the shape
  // `listFilesRecursive` really returns (full relative paths, dirs AND files),
  // and is now the tree's ONLY data source (editor overhaul: hierarchical
  // tree). `buildFileTree` turns it into the nested tree client-side, the
  // same as the real app. Root keeps `foo.ts` for the layout specs.
  let entries: Array<{ name: string; type: 'file' | 'dir'; dirty?: boolean }> = [
    { name: 'zeta.ts', type: 'file' },
    { name: 'src', type: 'dir' },
    { name: 'src/index.ts', type: 'file' },
    { name: 'src/components', type: 'dir' },
    { name: 'src/components/Panel.tsx', type: 'file' },
    { name: 'foo.ts', type: 'file' },
    { name: 'assets', type: 'dir' },
    // Editor overhaul (binary preview) — a real extension for
    // `isPreviewableBinary` to key off; the harness's `/files/raw` stub below
    // answers every path with the same tiny PNG regardless of name.
    { name: 'assets/logo.png', type: 'file' },
    // Document editor (spec/14 § Document editor, step 1 of 3) — a real
    // extension for `isMarkdownPath` to key off, with one of every FORMAT
    // element so document-editor.spec.ts can prove rich rendering + round
    // trip in a real browser. Nested under `assets/`, not the root — the
    // root entry count is pinned exactly by browse-redesign.spec.ts.
    { name: 'assets/notes.md', type: 'file' },
    // Word import/export (spec/14 § Document editor, step 3 of 3) — a real
    // `.docx` for document-editor-word.spec.ts to open and convert in a real
    // browser.
    { name: 'assets/update.docx', type: 'file' },
  ];
  // job-skill-edit-link.spec.ts opens `.claude/skills/plant/SKILL.md` by path
  // (via the job editor's Edit link, not the tree), and `contentFor` below
  // answers any path regardless of `entries` — so that fixture file does not
  // need an `entries` row. It used to have one at the root, which silently
  // became a 5th row the browse-tree specs' root-count assertions didn't
  // expect.
  const fileBody = Array.from({ length: 60 }, (_v, i) => `const line${i} = ${i};`).join('\n');
  const skillBody = '# plant\n\nSow what is in season.\n';
  const notesBody =
    '# Garden notes\n\n' +
    'A paragraph with **bold**, *italic* and a [link](https://example.com).\n\n' +
    '- [ ] water the tomatoes\n' +
    '- [x] weed the bed\n\n' +
    '| plant | bed |\n' +
    '| --- | --- |\n' +
    '| tomato | 2 |\n';
  // Word import (spec/14 § Document editor, step 3 of 3): the markdown a
  // `/doc/convert` call produces, keyed by the `.md` path it lands at — so a
  // subsequent `/files?path=` read of the just-converted file sees real
  // content rather than the generic `fileBody` fixture.
  const convertedDocxContent = new Map<string, string>();
  const contentFor = (path: string): string =>
    convertedDocxContent.get(path) ??
    (path.endsWith('SKILL.md') ? skillBody : path.endsWith('notes.md') ? notesBody : fileBody);
  // `&filesDelay=<ms>` holds every /files response open for that long, so the
  // browser's LOADING states are observable in a real browser. Without it the
  // stub answers in the same microtask and no spec can ever see the tree
  // skeleton, the editor cover or the ⌘P picker's placeholder — which is how
  // "the file viewer just looks empty while it loads" went unnoticed.
  const filesDelay = Number(params.get('filesDelay') ?? '0');
  // Document editor (spec/14 § Document editor, step 2 of 3) — modes,
  // suggestions, comments, history. One in-memory sidecar per path, same
  // shape the host's `DocView` carries, mutated by the same `action.op`s
  // the real `/doc/action` route accepts — so document-editor-modes.spec.ts
  // can prove the real UI against this stub in a real browser.
  interface StubDocView {
    mode: 'change' | 'propose' | 'comment';
    suggestions: Array<{
      id: string;
      find: string;
      replace: string;
      status: 'pending' | 'accepted' | 'rejected';
      createdAt: number;
    }>;
    threads: Array<{
      id: string;
      anchor: string;
      resolved: boolean;
      comments: Array<{ id: string; author: 'user' | 'agent'; text: string; createdAt: number }>;
    }>;
    versions: Array<{
      id: string;
      content: string;
      savedBy: 'user' | 'agent';
      createdAt: number;
      restoredFrom?: string;
    }>;
    importWarnings?: string[];
  }
  const docViews = new Map<string, StubDocView>();
  // Seeded so document-editor-modes.spec.ts can exercise accept/reject
  // without a real agent turn — the same shape `patch_doc_suggest` lands.
  docViews.set('assets/notes.md', {
    mode: 'propose',
    suggestions: [
      { id: 'seed-1', find: 'bold', replace: 'BOLD', status: 'pending', createdAt: Date.now() },
    ],
    threads: [],
    // Seeded rather than pushed by the `file.write` WS path on save — this
    // harness mocks only `fetch`, not the host's own version-recording
    // (covered end-to-end instead by doc-actions.test.ts / doc-routes.e2e.test.ts).
    versions: [
      {
        id: 'seed-v1',
        content: 'A paragraph with **bold**.\n',
        savedBy: 'user',
        createdAt: Date.now(),
      },
    ],
  });
  let docIdSeq = 0;
  const nextDocId = (): string => `stub-${++docIdSeq}`;
  const docViewFor = (path: string): StubDocView => {
    let v = docViews.get(path);
    if (!v) {
      v = { mode: 'change', suggestions: [], threads: [], versions: [] };
      docViews.set(path, v);
    }
    return v;
  };
  // Editor overhaul (climb out of the repo, spec/14 § File browser): a tiny
  // host-wide filesystem for the breadcrumb/Places/host-picker/⌘P specs —
  // `/home/tom/projects/bus` is deliberately the SAME path as the chat
  // fixture's own folder above, so climbing out of the chat and back lands on
  // recognisable fixture data either way.
  const hostFs: Record<string, Array<{ name: string; type: 'file' | 'dir' }>> = {
    '/home/tom': [
      { name: 'projects', type: 'dir' },
      { name: '.claude', type: 'dir' },
    ],
    '/home/tom/projects': [
      { name: 'bus', type: 'dir' },
      { name: 'portfolio', type: 'dir' },
    ],
    '/home/tom/projects/bus': [
      { name: 'src', type: 'dir' },
      { name: 'foo.ts', type: 'file' },
    ],
    '/home/tom/projects/bus/src': [{ name: 'index.ts', type: 'file' }],
    '/home/tom/.claude': [
      { name: 'skills', type: 'dir' },
      { name: 'CLAUDE.md', type: 'file' },
    ],
    '/home/tom/.claude/skills': [{ name: 'plant', type: 'dir' }],
    '/home/tom/.claude/skills/plant': [{ name: 'SKILL.md', type: 'file' }],
  };
  const hostFsContent = (path: string): string =>
    path.endsWith('SKILL.md')
      ? '# plant\n\nSow what is in season.\n'
      : `// ${path}\nexport const x = 1;\n`;
  const realFetch = window.fetch.bind(window);
  window.fetch = ((input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.includes('/api/hosts/')) {
      const u = new URL(url, window.location.origin);
      const path = u.searchParams.get('path');
      if (u.pathname.endsWith('/files/content') && (init?.method ?? 'GET') === 'PUT') {
        const body = init?.body
          ? (JSON.parse(String(init.body)) as { path: string })
          : { path: '' };
        return Promise.resolve(
          new Response(JSON.stringify({ path: body.path, size: 20, version: 'v2' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        );
      }
      if (u.pathname.endsWith('/files/content')) {
        const content = hostFsContent(path ?? '');
        return Promise.resolve(
          new Response(JSON.stringify({ path, content, size: content.length, version: 'v1' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        );
      }
      // `/files` list — recursive or one level.
      const recursive = u.searchParams.get('recursive') === '1';
      const root = path ?? '/home/tom';
      if (recursive) {
        const flat: Array<{ name: string; type: 'file' | 'dir' }> = [];
        const walk = (dir: string, prefix: string): void => {
          for (const e of hostFs[dir] ?? []) {
            flat.push({ name: prefix + e.name, type: e.type });
            if (e.type === 'dir') walk(`${dir}/${e.name}`, `${prefix}${e.name}/`);
          }
        };
        walk(root, '');
        return Promise.resolve(
          new Response(JSON.stringify({ path: root, parent: null, entries: flat }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        );
      }
      const entries = hostFs[root] ?? [];
      const parent = root === '/' ? null : root.slice(0, root.lastIndexOf('/')) || '/';
      return Promise.resolve(
        new Response(JSON.stringify({ path: root, parent, entries }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    }
    if (url.includes('/doc/action') && (init?.method ?? 'GET') === 'POST') {
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      const path = body['path'] as string;
      const action = body['action'] as Record<string, unknown>;
      const v = docViewFor(path);
      const op = action['op'] as string;
      if (op === 'set_mode') v.mode = action['mode'] as StubDocView['mode'];
      else if (op === 'add_comment') {
        v.threads.push({
          id: nextDocId(),
          anchor: (action['anchor'] as string) ?? '',
          resolved: false,
          comments: [
            {
              id: nextDocId(),
              author: 'user',
              text: action['text'] as string,
              createdAt: Date.now(),
            },
          ],
        });
      } else if (op === 'reply_comment') {
        const t = v.threads.find((t) => t.id === action['threadId']);
        t?.comments.push({
          id: nextDocId(),
          author: 'user',
          text: action['text'] as string,
          createdAt: Date.now(),
        });
      } else if (op === 'resolve_comment') {
        const t = v.threads.find((t) => t.id === action['threadId']);
        if (t) t.resolved = action['resolved'] as boolean;
      } else if (op === 'accept_suggestion' || op === 'reject_suggestion') {
        const s = v.suggestions.find((s) => s.id === action['id']);
        if (s) s.status = op === 'accept_suggestion' ? 'accepted' : 'rejected';
      } else if (op === 'accept_all') {
        for (const s of v.suggestions) if (s.status === 'pending') s.status = 'accepted';
      } else if (op === 'reject_all') {
        for (const s of v.suggestions) if (s.status === 'pending') s.status = 'rejected';
      } else if (op === 'restore_version') {
        const ver = v.versions.find((ver) => ver.id === action['versionId']);
        if (ver) {
          v.versions.push({
            id: nextDocId(),
            content: ver.content,
            savedBy: 'user',
            createdAt: Date.now(),
            restoredFrom: ver.id,
          });
        }
      }
      return Promise.resolve(
        new Response(JSON.stringify(v), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    }
    if (url.includes('/doc/convert')) {
      // Word import (spec/14 § Document editor, step 3 of 3): a deliberately
      // fake conversion (no real mammoth in a browser-side stub) that still
      // exercises the real round trip — opening the `.md` it names, and
      // naming a warning rather than dropping it, exactly as the real host
      // conversion would for a document with something it couldn't carry
      // over.
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      const docxPath = body['path'] as string;
      const mdPath = docxPath.replace(/\.docx$/i, '.md');
      const warnings = ['A multi-column layout was flattened to a single column.'];
      convertedDocxContent.set(mdPath, '# Converted From Word\n\nThis came from update.docx.\n');
      if (!entries.some((e) => e.name === mdPath)) {
        entries = [...entries, { name: mdPath, type: 'file' }];
      }
      docViews.set(mdPath, {
        mode: 'change',
        suggestions: [],
        threads: [],
        versions: [],
        importWarnings: warnings,
      });
      return Promise.resolve(
        new Response(JSON.stringify({ mdPath, warnings, reused: false }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    }
    if (url.includes('/doc/export')) {
      // Download/Save as (spec/14 § Document editor, step 3 of 3) — real
      // bytes shaped enough to prove the browser-side download path (object
      // URL + anchor click), not a real conversion.
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      const path = body['path'] as string;
      const format = body['format'] as 'docx' | 'pdf' | 'md';
      const stem = path.replace(/\.md$/i, '');
      const outPath = `${stem}.${format}`;
      const bytes =
        format === 'pdf'
          ? '%PDF-1.4 fake pdf bytes'
          : format === 'docx'
            ? 'PK fake docx bytes'
            : contentFor(path);
      const mimeType =
        format === 'pdf'
          ? 'application/pdf'
          : format === 'docx'
            ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
            : 'text/markdown';
      return Promise.resolve(
        new Response(bytes, {
          status: 200,
          headers: {
            'content-type': mimeType,
            'content-disposition': `attachment; filename="${outPath.split('/').pop()}"`,
            'x-patch-doc-path': outPath,
            'x-patch-doc-warnings': '[]',
          },
        }),
      );
    }
    if (url.includes('/doc?') || url.endsWith('/doc')) {
      const reqPath = new URL(url, window.location.origin).searchParams.get('path') ?? '';
      return Promise.resolve(
        new Response(JSON.stringify(docViewFor(reqPath)), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    }
    if (url.includes('/files/raw')) {
      // Editor overhaul (binary preview): served as real bytes, not JSON — a
      // 1x1 transparent PNG is enough to prove the `<img>` path renders.
      const png = Uint8Array.from(
        atob(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        ),
        (c) => c.charCodeAt(0),
      );
      return Promise.resolve(
        new Response(png, { status: 200, headers: { 'content-type': 'image/png' } }),
      );
    }
    if (url.includes('/files') && (init?.method ?? 'GET') === 'POST') {
      // Editor overhaul (inline create + rename): the file browser's
      // create/rename/delete. Mutates the in-memory `entries` list the same
      // way the real host would, so a create-then-rename round trip in a
      // real browser reflects what actually landed.
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      const op = body['op'] as string;
      const opPath = body['path'] as string;
      const to = body['to'] as string | undefined;
      let landed = opPath;
      if (op === 'create' || op === 'create_dir') {
        entries = [...entries, { name: opPath, type: op === 'create' ? 'file' : 'dir' }];
      } else if (op === 'rename' && to) {
        entries = entries.map((e) =>
          e.name === opPath || e.name.startsWith(`${opPath}/`)
            ? { ...e, name: to + e.name.slice(opPath.length) }
            : e,
        );
        landed = to;
      } else if (op === 'delete') {
        entries = entries.filter((e) => e.name !== opPath && !e.name.startsWith(`${opPath}/`));
      }
      return Promise.resolve(
        new Response(JSON.stringify({ path: landed }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    }
    if (url.includes('/files')) {
      const reqPath = new URL(url, window.location.origin).searchParams.get('path') ?? '';
      // `ref=head` on `foo.ts` deliberately diverges from the working tree
      // (one changed line) so the "Git diff" meta-strip toggle has something
      // real to open against in a real browser (e2e: diff-buttons-explained).
      // Every other file's HEAD matches its working tree — e.g. the ⌘P index
      // walk never sends `ref=head`, so it is unaffected.
      const isHeadRef = url.includes('ref=head');
      const content =
        isHeadRef && reqPath === 'foo.ts'
          ? contentFor(reqPath).replace('const line0 = 0;', 'const line0 = -1;')
          : contentFor(reqPath);
      const body = url.includes('recursive=1')
        ? { entries }
        : { path: reqPath, content, size: content.length };
      const res = new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
      if (filesDelay > 0) {
        return new Promise<Response>((resolve) => {
          window.setTimeout(() => resolve(res), filesDelay);
        });
      }
      return Promise.resolve(res);
    }
    return realFetch(input as RequestInfo, init);
  }) as typeof window.fetch;
  if (editorParam === 'browse') {
    registerEditorFixtureTab(() => {
      openRef({ kind: 'files', chatId });
    });
  }
}

// `?editor=diff` opens the Monaco DIFF editor as a file tab over a seeded
// change set (one file, one line removed and one added), so its theming and
// add/remove contrast can be measured in a real browser at a real colour
// scheme (Todoist: "diff not visible on dark mode").
if (editorParam === 'diff') {
  registerEditorFixtureTab(() => {
    useUiStore.getState().openFileDiff({
      chatId,
      changeSet: [
        {
          path: 'src/foo.ts',
          original: ['const kept = 1;', 'const removedLine = 2;', 'const tail = 3;'].join('\n'),
          modified: ['const kept = 1;', 'const addedLine = 4;', 'const tail = 3;'].join('\n'),
        },
      ],
      activeIndex: 0,
    });
  });
}
// `?editor=write` opens a file tab exactly as a `Write` permission request
// leaves it (api/ws.ts): a pending diff whose original side is empty,
// because the request's args ARE the whole new file and there is no baseline.
// spec/14 § Diff editor says that opens as the plain single-pane editor.
if (editorParam === 'write') {
  useUiStore.getState().setPendingDiff({
    requestId: 'req-write-1',
    chatId,
    tool: 'Write',
    filePath: '/home/tom/projects/bus/src/brandNew.ts',
    original: '',
    modified: ['const wholeFileWrite = 1;', 'const secondLine = 2;', ''].join('\n'),
  });
  registerEditorFixtureTab(() => {
    openRef({ kind: 'file', chatId, path: 'src/brandNew.ts' });
  });
}
// `?editor=write-changeset` is the OTHER entry point to the same rule: a
// change-set entry (from clicking a tool call, or ⌘') for a file with no
// committed baseline, so lib/openDiff.ts built it with an empty original side.
if (editorParam === 'write-changeset') {
  registerEditorFixtureTab(() => {
    useUiStore.getState().openFileDiff({
      chatId,
      changeSet: [
        {
          path: 'src/brandNew.ts',
          original: '',
          modified: ['const wholeFileWrite = 1;', 'const secondLine = 2;', ''].join('\n'),
        },
      ],
      activeIndex: 0,
    });
  });
}
// `?meeting=demo` plays a scripted call into a live meeting, a line every 3 s,
// so the panel can be watched filling up. Harness only, never in production.
if (params.get('meeting') === 'demo') {
  const t0 = Date.now();
  const start: MeetingState = {
    status: 'live',
    startedAt: t0,
    elapsedBaseMs: 0,
    resumedAt: t0,
    now: null,
    summary: null,
    topics: [],
    actions: [],
    cards: [],
    researchOn: true,
    transcript: [],
    error: null,
  };
  useMeetingStore.getState().apply(chatId, start);
  let i = 0;
  const feed = window.setInterval(() => {
    const line = DEMO_SCRIPT[i++];
    const cur = useMeetingStore.getState().byChat[chatId];
    if (!line || !cur || cur.status !== 'live') return window.clearInterval(feed);
    useMeetingStore.getState().apply(chatId, {
      ...cur,
      transcript: [
        ...cur.transcript,
        {
          at: Date.now() - t0,
          speaker: line.speaker,
          ...(line.name !== undefined ? { name: line.name } : {}),
          text: line.text,
        },
      ],
    });
  }, 3000);
}
// `?voice=call|hands-free` opens a sustained voice session, so the top voice
// bar (spec/07 § Session modes) can be measured in a real browser: it is IN
// FLOW above the columns, which is the one thing jsdom cannot show. `?voiceLine`
// seeds what the line last heard-and-dropped, for the heard-not-sent state.
const voiceParam = params.get('voice');
// Calls have no host here: the page is signed in as `harness-self` unless a spec has
// signed it in as someone else, and the commands it sends are answered as a host would.
if (decodeSurfaceClaims() === null) {
  saveCredential(
    `h.${btoa(JSON.stringify({ surface_id: 'harness-self', surface_kind: 'web' }))}.s`,
  );
}
// The harness has no AppShell, so it follows a call's moves itself (spec/07 § Switching a call's chat).
startCallSwitchFollow();
let harnessCallRev = 1000;
callCommands.request = (request) => {
  const me = callSurface.id() as string;
  const answer = standInAnswer(request, useVoiceStore.getState().calls, {
    surfaceId: me,
    surfaceKind: 'web',
    newCallId: `harness-call-${harnessCallRev}`,
    now: Date.now(),
  });
  if (answer !== null) {
    useVoiceStore.getState().applyCallRecord({ ...answer, rev: ++harnessCallRev }, me);
  }
};
const shellParam =
  params.get('shell') !== null || voiceParam !== null || params.get('remoteCall') !== null;
// Without a fake audio socket (`ws=fake`) there is no host to open a line on: a call this page holds has one that is simply up.
if (params.get('ws') !== 'fake') {
  __setAudioOpenerForTests(async (opts) => {
    opts.callbacks.onState?.('listening', 'harness-session');
    return {
      sessionId: 'harness-session',
      chatId: opts.chatId,
      setMuted: () => undefined,
      setSessionMode: () => undefined,
      speak: () => undefined,
      sendPcm: () => undefined,
      finishDictation: () => undefined,
      isMuted: () => false,
      send: () => true,
      end: () => undefined,
    };
  });
}
if (voiceParam === 'call' || voiceParam === 'hands-free') {
  useVoiceStore.getState().setIntent({ mode: voiceParam });
  useVoiceStore.getState().applyCallRecord(
    {
      callId: 'harness-call',
      kind: 'agent',
      chatId,
      state: 'live',
      surfaceId: 'harness-self',
      surfaceKind: 'web',
      sessionId: null,
      startedAt: Date.now(),
      rev: 1,
    },
    'harness-self',
  );
  useVoiceStore.getState().setCallPhase('listening');
  const dropped = params.get('voiceLine');
  if (dropped !== null) useVoiceStore.getState().setCallUnaddressed(dropped);
  // `?voiceCost=0.02` (or `0.02~` for an estimate) seeds the cost the host last sent.
  const cost = params.get('voiceCost');
  if (cost !== null) {
    useVoiceStore
      .getState()
      .setCallCost({ usd: Number.parseFloat(cost), estimate: cost.endsWith('~') });
  }
}

// `?remoteCall=mobile|web|desktop` seeds a call live on ANOTHER surface, so the
// call-in-progress banner (spec/07 § A call can move between devices) can be
// measured in the real shell.
const remoteCallParam = params.get('remoteCall');
if (remoteCallParam !== null) {
  useVoiceStore.getState().applyCallRecord(
    {
      callId: 'remote-1',
      kind: 'agent',
      chatId,
      state: 'live',
      surfaceId: 'other-surface',
      surfaceKind: remoteCallParam,
      sessionId: null,
      startedAt: Date.now(),
      rev: 1,
    },
    'harness-self',
  );
}

// `?meeting=live|paused|ended` seeds the chat with a meeting (meeting mode), and
// `window.__meetingStore` lets a spec play the host's `meeting.state` replies.
(window as unknown as { __meetingStore?: typeof useMeetingStore }).__meetingStore = useMeetingStore;
(window as unknown as { __chatStore?: typeof useChatStore }).__chatStore = useChatStore;
const meetingParam = params.get('meeting');
if (meetingParam === 'live' || meetingParam === 'paused' || meetingParam === 'ended') {
  const t0 = Date.now();
  const seeded: MeetingState = {
    status: meetingParam,
    startedAt: t0 - 34 * 60_000,
    ...(meetingParam === 'ended' ? { endedAt: t0 } : {}),
    elapsedBaseMs: meetingParam === 'live' ? 0 : 52 * 60_000,
    ...(meetingParam === 'live' ? { resumedAt: t0 - 34 * 60_000 - 12_000 } : {}),
    now:
      meetingParam === 'ended'
        ? null
        : {
            headline: 'Dev is arguing the ledger split should wait until after Black Friday',
            bullets: [
              'Risk: migrating during peak traffic',
              'Priya wants it before the statement run',
            ],
            who: 'Dev, Priya',
          },
    summary:
      meetingParam === 'ended'
        ? {
            headline: 'Ledger split goes ahead in November behind a flag',
            bullets: ['3 decisions · 5 actions'],
          }
        : null,
    ...(meetingParam === 'ended'
      ? {
          nameFixes: [{ from: 'Weka', to: 'WECA' }],
          writeup: {
            title: 'Bus fund planning call',
            sections: [
              {
                heading: 'Where we landed',
                items: [
                  { text: 'Go in positive and aligned with what WECA wants', mine: true },
                  { text: 'Main lever is the capital pipeline, set in the next year' },
                ],
              },
              {
                heading: 'Open questions',
                items: [{ text: 'How the forum sits alongside the bus users group' }],
              },
            ],
          },
        }
      : {}),
    topics: [
      {
        id: 't1',
        at: 22 * 60_000 + 5000,
        title: 'Decision: Dev: split the points ledger into its own service',
        points: ['Own service'],
        decided: true,
      },
      {
        id: 't2',
        at: 31 * 60_000 + 40_000,
        title: 'Sam: the failing tests are down to an empty sandbox credit balance',
        points: ['Sandbox out of credit'],
        decided: false,
      },
      {
        id: 't3',
        at: 30_000,
        title: 'Decision: Priya: release 4.2 ships on Monday',
        points: ['Ships Monday'],
        decided: true,
      },
    ],
    actions: [
      {
        id: 'a1',
        kind: 'mine',
        title: "Top up Sam's sandbox credit by £50",
        why: 'Sam: tests keep failing',
        at: 31 * 60_000 + 40_000,
        status: 'pending',
      },
      {
        id: 'a2',
        kind: 'other',
        owner: 'Priya',
        title: 'Send the Q3 retention deck',
        why: 'Priya offered to share it',
        at: 22 * 60_000 + 5000,
        status: 'pending',
      },
      {
        id: 'a3',
        kind: 'agent',
        title: 'Find dates for the vendor review',
        why: 'Dev: we need a slot before the 20th',
        at: 9 * 60_000,
        status: 'pending',
      },
    ],
    researchOn: true,
    myNotes: '01:40 ask Marco about the sandbox budget\n22:30 check the flag plan with Priya',
    ...(meetingParam === 'live'
      ? { live: "If we do it in November we're migrating in the busiest week of the year." }
      : {}),
    cards: [
      {
        id: 'k3',
        kind: 'answer',
        key: 'how does the booking service work',
        title: '"How does the booking service work?"',
        at: 17 * 60_000 + 33_000,
        bullets: ['Seats are held for 10 minutes while you pay'],
        source: { name: 'Booking help page', url: 'https://example.org/help' },
      },
      {
        id: 'k2',
        kind: 'fact',
        key: 'the ferry carries about fifty cars',
        title: '"The ferry carries about fifty cars"',
        at: 23 * 60_000 + 41_000,
        verdict: 'off',
        bullets: ['The operator lists a deck capacity of 40 cars'],
        source: { name: 'Operator fleet page', url: 'https://example.org/fleet' },
      },
      {
        id: 'k1',
        kind: 'explained',
        key: 'harbour levy',
        title: 'Harbour levy',
        at: 24 * 60_000 + 46_000,
        bullets: [
          'A charge each ship pays to use the port',
          'Set by the harbour authority each year',
        ],
      },
    ],
    transcript: [
      { at: 20_000, speaker: 'them', name: 'Priya', text: 'Morning all.' },
      { at: 25_000, speaker: 'them', name: 'Dev', text: 'Morning.' },
      {
        at: 33 * 60_000 + 58_000,
        speaker: 'them',
        text: "If we do it in November we're migrating in the busiest week of the year.",
      },
      {
        at: 33 * 60_000 + 59_000,
        speaker: 'them',
        voice: 2,
        text: 'And the freeze starts the week after.',
      },
      {
        at: 34 * 60_000 + 3000,
        speaker: 'you',
        text: 'But the statement run on the first will lock it again.',
      },
    ],
    error: null,
  };
  useMeetingStore.getState().apply(chatId, seeded);
  // Reply timestamps, so a spec can place a notes change inside one reply (the chip under it).
  useChatStore.setState((st) => ({
    timelines: {
      ...st.timelines,
      [chatId]: (st.timelines[chatId] ?? []).map((e) =>
        isLogged(e) && e.kind === 'message' && e.messageAt === undefined
          ? { ...e, messageAt: 1760000000000 + e.seq * 1000 }
          : e,
      ),
    },
  }));
}

// `?route=/settings` drives an arbitrary initial route (else a chat).
// `?inbox=demo` turns the Inbox on and seeds open reports (spec/01 § Reports), as
// `reports.state` would: one on `chat_artifact` (so its Triage card shows the
// report) and one on `chat_md`. Without it no report is open.
if (params.get('inbox') === 'demo') {
  (window as unknown as { __reports?: typeof useReportsStore }).__reports = useReportsStore;
  const now = Date.now();
  useReportsStore.getState().apply({
    type: 'reports.state',
    open: [
      {
        id: 'r-email',
        chatId: 'chat_artifact',
        title: '3 emails need a reply today',
        body: '- **Ruth**: Saturday plans, wants an answer tonight\n- **Plumber**: boiler service quote, £340\n- **Council**: parking permit renews 3 January\n\nFiled 14 newsletters and 6 receipts.',
        createdAt: now - 2 * 3_600_000,
      },
      {
        id: 'r-bugs',
        chatId: 'chat_md',
        title: '2 new bugs filed',
        body: '- Jobs page: Run now does nothing on an expired job\n- Phone: the Pads list never finishes loading offline',
        createdAt: now - 5 * 3_600_000,
      },
    ],
  });
}

const initialRoute = params.get('route') ?? `/chats/${chatId}`;

// Boot the layout as the app does (saved layout, then the route's page), without the
// address bar: the harness's own URL carries its fixtures.
if (!isBarePath(new URL(initialRoute, 'http://patch.local').pathname)) {
  useLayoutStore.getState().load(loadLayout(localStorage));
  openPath(initialRoute);
  saveLayout(localStorage, useLayoutStore.getState());
  if (sessionStorage.getItem(EDITOR_FIXTURE_APPLIED_KEY) !== '1') {
    sessionStorage.setItem(EDITOR_FIXTURE_APPLIED_KEY, '1');
    editorFixture.open?.();
  }
  persistOnChange();
}

// The real global shortcut hook, wired to handlers that only record which
// action fired on `window.__shortcutCalls`. It lets e2e prove in a REAL browser
// that a chord does (or does NOT) reach an app action — e.g. ⌘A must fall
// through to the OS so it selects the transcript (spec/14 § Reserved OS chords).
function recordingHandlers(): ShortcutHandlers {
  const calls: string[] = ((window as unknown as { __shortcutCalls?: string[] }).__shortcutCalls =
    []);
  const record = (name: string) => (): void => {
    calls.push(name);
  };
  return {
    // The one handler whose behaviour is pure DOM and route-independent:
    // ⌘K/⌘F resolution (`lib/searchTarget.ts`). Record it AND run the
    // real thing, so an e2e can assert where focus actually landed and whether
    // the chord was taken — recording alone could not tell them apart.
    onSearch: (chord) => {
      calls.push('search');
      return runSearchChord(chord, useUiStore.getState().openSearch);
    },
    onNewChat: record('newChat'),
    onNewChatPicker: record('newChatPicker'),
    onJumpOldestUnread: record('jumpOldestUnread'),
    onPrevFolder: record('prevFolder'),
    onNextFolder: record('nextFolder'),
    onJumpManager: record('jumpManager'),
    onArchiveCurrent: record('archiveCurrent'),
    onFilePicker: record('filePicker'),
    onDiffViewer: record('diffViewer'),
    // ⌘⇧' (spec/14 § Panes and tabs): same real-wiring reasoning as
    // `onToggleEditor`/`onToggleTerminal` above.
    onFileBrowser: () => {
      record('fileBrowser')();
      const chatId = focusedChatId(useLayoutStore.getState());
      openRef(chatId ? { kind: 'files', chatId } : { kind: 'hostFiles' });
    },
    // Recorded, and routed to the open composer exactly as AppShell does.
    onVoiceHoldStart: (at: number) => {
      record('voiceHoldStart')();
      const open = focusedChatId(useLayoutStore.getState());
      if (open) composerHotkeyDown(open, at);
    },
    onVoiceHoldEnd: (_held: number, at: number) => {
      record('voiceHoldEnd')();
      composerHotkeyUp(at);
    },
    onGlobalVoiceStart: record('globalVoiceStart'),
    onGlobalVoiceEnd: record('globalVoiceEnd'),
    onToggleSidebar: record('toggleSidebar'),
    onToggleZen: () => {
      record('toggleZen')();
      const ui = useUiStore.getState();
      if (ui.zenMode || focusedChatId(useLayoutStore.getState())) {
        ui.setZenMode(!ui.zenMode);
      }
    },
    onToggleArchived: record('toggleArchived'),
    onPrevChat: record('prevChat'),
    onNextChat: record('nextChat'),
    onCheatSheet: record('cheatSheet'),
    // ⌥E / ⌃` (spec/14 § Panes and tabs): recorded AND wired to the real
    // layoutStore action, same reasoning as `onCloseTab`/`onSplitPane` below —
    // a spec needs the tab to actually open/focus/close, not just confirm the
    // chord was recognised. Mirrors `AppShell.tsx`'s own wiring exactly.
    onToggleEditor: () => {
      record('toggleEditor')();
      const chatId = focusedChatId(useLayoutStore.getState());
      if (!chatId) return;
      toggleRef({ kind: 'files', chatId });
    },
    onCaptureScreen: record('captureScreen'),
    onToggleTerminal: () => {
      record('toggleTerminal')();
      const chatId = focusedChatId(useLayoutStore.getState());
      if (!chatId) return;
      toggleRef({ kind: 'terminal', chatId });
    },
    // Panes and tabs (spec/14 § Panes and tabs): recorded AND wired to the
    // real layoutStore actions, like `onVoiceHoldStart` below — an e2e spec
    // needs the chord to actually close/switch/split, not just confirm it
    // was recognised. Mirrors `AppShell.tsx`'s own wiring exactly.
    onCloseTab: () => {
      record('closeTab')();
      void useLayoutStore.getState().closeTab(focusedTab(useLayoutStore.getState()).id);
    },
    onPrevTab: () => {
      record('prevTab')();
      useLayoutStore.getState().cycleTab(-1);
    },
    onNextTab: () => {
      record('nextTab')();
      useLayoutStore.getState().cycleTab(1);
    },
    onSplitPane: () => {
      record('splitPane')();
      useLayoutStore.getState().split();
    },
    onBack: record('back'),
    onForward: record('forward'),
  };
}

const harnessShortcutHandlers = recordingHandlers();

// `?ws=fake` hands ChatRoute a stand-in socket. Everything else in the harness
// deliberately runs with `ws={null}` — most specs want the not-connected path —
// but the terminal cannot be exercised at all without one: its session only
// reaches `live` once the host answers `patch.terminal.open` with a
// `patch.terminal.ready`, and nothing that depends on a live shell (running a
// command, echoing it) can happen before that. So this records every frame on
// the same `__wsSent` array the rest of the harness asserts against, and
// answers an open with a ready.
const harnessWs: Connection | null =
  params.get('ws') === 'fake'
    ? ({
        send: (event: WireEvent) => {
          wsSent.push(event);
          if (event.type === 'patch.terminal.open') {
            useTerminalStore.getState().ingest({
              type: 'patch.terminal.ready',
              sessionId: event.sessionId,
              cwd: event.folder ?? '/home/tom/projects/patch',
            });
          }
        },
        requestHistory: () => {},
        restartHistory: () => {},
      } as unknown as Connection)
    : null;

// Mirrors AppShell's desktop-shell navigate subscription (spec/09 § `### desktop`
// — a clicked native toast opens the chat it came from). It must live INSIDE the
// router, since it routes; AppShell is itself inside one, the harness's Harness
// is not. Stub `window.patch.onNavigate` in an init script and an e2e can fire
// the shell's IPC at the real hook.
function DesktopNavigationBridge(): null {
  useDesktopNavigation();
  return null;
}

// Same reason as DesktopNavigationBridge above: `chat-view` scope (spec/14
// § Discoverability) reads `useLocation()`, so this has to live INSIDE the
// router too.
function GlobalShortcuts(): null {
  const location = useLocation();
  useShortcuts(harnessShortcutHandlers, { isChatView: isChatViewPath(location.pathname) });
  return null;
}

function DiscardUnsentNewChats(): null {
  useDiscardUnsentNewChats();
  return null;
}

function Harness(): JSX.Element {
  // Mirrors AppShell's global wiring so e2e can exercise the real thing.
  useLinkClick();
  // Mirrors AppShell's batch watcher, so the batch notification (and the click
  // through to the batch view it now offers) is exercisable against the real
  // toast rather than a stand-in. Seed `patch.batch.members` in an init script
  // and the all-ready notice fires on mount off the harness's own chats.
  useBatchWatcher();
  // Mirrors AppShell's cold-start folder-roster fetch (spec/04 § Folders →
  // Folder roster). The store hydration above cannot stand in for it: the whole
  // point of the roster is to carry folders whose chats are ALL archived, and
  // after a real reload those chats are ABSENT from the hydrated roster. Specs
  // stub `/api/chats/folders` with `page.route`; unstubbed it 404s in the
  // harness and the roster simply stays empty, which is the pre-fix behaviour.
  useEffect(() => {
    void (async () => {
      const res = await fetch('/api/chats/folders');
      if (!res.ok) return;
      const body = (await res.json()) as {
        folders: Array<{ folder: string; hostId: string; lastUpdated: number }>;
      };
      useSidebarStore.getState().setFolderRoster(body.folders);
    })();
  }, []);
  // Mirrors AppShell's section counts (spec/04 § Section counts) by calling the
  // very same hook, so the collapsed sidebar badges — and their refresh when a
  // chat is archived — are exercised here rather than re-implemented. Specs stub
  // `/api/chats/counts` with `page.route`; unstubbed it 404s and the counts stay
  // null, which draws no badge (the pre-fix appearance).
  useSectionCounts();
  // Mirrors AppShell's boot load of account preferences (spec/04 § History —
  // the provider-switch confirmation reads `suppressProviderSwitchWarning`
  // from here on every route, not just /settings). Unstubbed `/api/settings`
  // 404s in the harness and preferences just stay at their default, matching
  // the folder-roster fetch above rather than surfacing a toast no spec here
  // asserts on.
  useEffect(() => {
    void usePreferencesStore.getState().load();
  }, []);
  // spec/14 ## Layout → Narrow widths: same auto-collapse/auto-close hook
  // AppShell uses, so the narrow-layout e2e specs exercise the real thing
  // against the real `.three-col`/`.sb`/`.editor-rail` CSS.
  useResponsiveShell();
  // Mirrors AppShell's document-title sync (App Updates: "should show which
  // workspace I am in somewhere"), so an e2e spec can assert on `document.title`
  // against the real hook rather than a stand-in.
  useDocumentTitleSync();
  const zen = useZenMode();
  const { running: batchRunning } = useBatchView();
  const sidebarCollapsed = useUiStore((s) => s.sidebarCollapsed) && !batchRunning;
  const sidebarWidth = useUiStore((s) => s.sidebarWidth);
  const sidebarMini = useUiStore((s) => s.sidebarMini);
  const setSidebarWidth = useUiStore((s) => s.setSidebarWidth);
  const resetSidebarWidth = useUiStore((s) => s.resetSidebarWidth);
  // `?route=/sidebar-window` — AppShell serves this as a BARE route (no docked
  // sidebar, no chat panel, no editor rail), so the harness mirrors that shape
  // instead of nesting it in the three-column shell. Rendering it inside the
  // shell would draw a second, docked Sidebar beside it and measure nothing
  // real.
  // `?route=/welcome…` — also a bare route in AppShell: the setup steps after
  // the desktop app's first run (spec/05 § Desktop first run).
  if (initialRoute.startsWith('/welcome') || initialRoute.startsWith('/connect')) {
    return (
      <div className="app-shell bare" data-testid="app-shell-bare" style={{ height: '100vh' }}>
        <MemoryRouter initialEntries={[initialRoute]}>
          <Routes>
            <Route path="/welcome" element={<WelcomeRoute />} />
            <Route path="/connect" element={<ConnectRoute />} />
            <Route path="/" element={<div data-testid="harness-root" />} />
          </Routes>
          <PromptModal />
          <ChoiceModal />
        </MemoryRouter>
      </div>
    );
  }
  if (initialRoute === '/sidebar-window') {
    return (
      <div className="app-shell bare" data-testid="app-shell-bare" style={{ height: '100vh' }}>
        <MemoryRouter initialEntries={[initialRoute]}>
          <GlobalShortcuts />
          <SidebarWindowRoute />
        </MemoryRouter>
      </div>
    );
  }
  const columns = (
    <div
      className={`three-col ${sidebarCollapsed ? 'sidebar-collapsed' : ''}${zen ? ' zen' : ''}`}
      style={!shellParam ? { height: '100vh' } : { flex: '1 1 auto', minHeight: 0 }}
    >
      <MemoryRouter initialEntries={[initialRoute]}>
        <GlobalShortcuts />
        <DesktopNavigationBridge />
        {/* Mirrors AppShell: a new chat left empty is deleted on leaving it. */}
        <DiscardUnsentNewChats />
        {sidebarCollapsed || zen ? null : sidebarMini ? <MiniSidebar /> : <Sidebar />}
        <SidebarBackdrop />
        {/* AppShell's sidebar divider. Mirrored here so the narrow-width specs
            can see that the drawer drops it — without it in the harness, an
            "is not drawn" assertion passes against an element that never
            existed. */}
        {sidebarCollapsed || zen ? null : (
          <ColumnDivider
            side="left"
            width={sidebarMini ? SIDEBAR_MINI_WIDTH : sidebarWidth}
            onResize={setSidebarWidth}
            onReset={resetSidebarWidth}
            className="grip"
            testId="sidebar-divider"
          />
        )}
        {/* Mirrors AppShell; it sits inside the router. Empty until a host's verdict is not compatible. */}
        <NeedsUpdateBanner />
        <PaneTree ws={harnessWs} navSlot={sidebarCollapsed || sidebarMini} />
        {params.get('viewsync') === '1' ? <ViewPositionSync ws={harnessWs} /> : null}
        {/* Mirrors AppShell: after the tab tree, so its no-drag hole is folded
            in after the first tab row's drag region (spec/05 § Window chrome). */}
        {zen ? null : <SidebarExpandButton />}
        {zen ? null : <ToolsPanel />}
        {zen ? null : <ContextPanel />}
        <SideThreadsReconciler />
        <SideThreadsPanel floating />
        <ConfirmModal />
        <SignInApprovalPrompt />
        <PromptModal />
        <ChoiceModal />
        {/* Mirrors AppShell: the toast queue is the app's ONE error surface
            (spec/12 § Principles), so e2e can see what a failure actually
            looks like instead of asserting against a stand-in. */}
        <ErrorToasts />
        {/* Mirrors AppShell: inside the router, so a click can go back to the input. */}
        <DictationPopup />
        <FeatureSetupModal />
        <SnoozeSheet />
        <GoalEditorHost />
        <TooltipHost />
        <DevErrorOverlay />
      </MemoryRouter>
    </div>
  );
  // Mirrors AppShell's pending-update and offline banners. A FRAGMENT, and
  // above the columns: both render null in their resting state (no staged
  // update; harness boots `connection: 'connected'` above), so for every
  // layout spec — none of which stub a desktop shell or force a disconnect —
  // the DOM is byte-for-byte what it was, and no column measurement moves.
  const withChrome = (
    <>
      <OfflineLine />
      <UpdateBanner />
      {columns}
      <VoiceNoteOverlay />
    </>
  );
  // Without `?voice` the harness is the columns alone, exactly as every layout
  // spec already measures them. With it, they sit under the real app-shell
  // column so the bar is laid out against them for real.
  if (!shellParam) return withChrome;
  return (
    <div className="app-shell" data-testid="app-shell" style={{ height: '100vh' }}>
      <MemoryRouter initialEntries={[initialRoute]}>
        <VoiceBar />
      </MemoryRouter>
      {withChrome}
    </div>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('#root missing');
// The sounds were warming since the top of this file; wait for them, so the
// bar a seeded call mounts has them ready.
await callSoundsWarmed;

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <Harness />
    </QueryClientProvider>
  </StrictMode>,
);
