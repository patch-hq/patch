// AppShell — three-column layout (sidebar / main fills / editor right rail)
// per spec/14 ## Layout, plus the Tools sidebar (spec/14 § Tools panel) as its
// own column between the main column and the editor rail while it is open —
// App Updates: "tools should show in its own sidebar on right hand side."
// Editor right-rail starts collapsed (group 19 mounts the
// Monaco editor + diff viewer + file browser). Hosts the global
// keyboard-shortcut wiring, the offline banner, the incoming-call banner,
// and the routed main panel.

import type { JSX } from 'react';
import { useEffect, useRef, useState } from 'react';
import { useInstallPickedProviders } from './lib/useInstallPickedProviders.js';
import { Routes, Route, useNavigate, useLocation } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { SPECIAL_THREAD_IDS } from '@patch/wire';
import { Sidebar } from './components/Sidebar.js';
import { SnoozeSheet } from './components/SnoozeSheet.js';
import { loadSnoozedChats } from './lib/snoozedRows.js';
import { pruneDeviceCopy } from './lib/pruneDeviceCopy.js';
import { MiniSidebar } from './components/MiniSidebar.js';
import { SidebarExpandButton } from './components/SidebarExpandButton.js';
import { SidebarBackdrop } from './components/SidebarBackdrop.js';
import { ToolsPanel } from './components/ToolsPanel.js';
import { SideThreadsPanel, SideThreadsReconciler } from './components/SideThreadsPanel.js';
import { ColumnDivider } from './components/ColumnDivider.js';
import { OfflineBanner } from './components/OfflineBanner.js';
import { TimersBar } from './components/TimersBar.js';
import { CardsBar } from './components/CardsBar.js';
import { initDesktopTimers } from './lib/desktopTimers.js';
import { HostOfflineBanner } from './components/HostOfflineBanner.js';
import { UpdateBanner } from './components/UpdateBanner.js';
import { MeetingDetectionBanner } from './components/MeetingDetectionBanner.js';
import { ConnectionDiagnosticsGate } from './components/ConnectionDiagnostics.js';
import { IncomingCallBanner } from './components/IncomingCallBanner.js';
import { SignInApprovalPrompt } from './components/SignInApprovalPrompt.js';
import { VoiceBar } from './components/VoiceBar.js';
import { VoiceNoteOverlay } from './components/VoiceNoteOverlay.js';
import { VoicePermissionBanner } from './components/VoicePermissionBanner.js';
import { ShortcutCheatSheet } from './components/ShortcutCheatSheet.js';
import { GettingStarted } from './components/GettingStarted.js';
import { ErrorToasts } from './components/ErrorToasts.js';
import { TimeZoneOffer } from './components/TimeZoneOffer.js';
import { ConfirmModal } from './components/ConfirmModal.js';
import { SpeechSetupModal } from './components/SpeechSetupModal.js';
import { FeatureSetupModal } from './components/FeatureSetupModal.js';
import { PromptModal } from './components/PromptModal.js';
import { TooltipHost } from './components/TooltipHost.js';
import { ChatPaneRoute } from './routes/ChatPaneRoute.js';
import { openMostRecentEditDiff, relativeToChatFolder } from './lib/openDiff.js';
import { permissionDeliveryTracker } from './lib/permissionDeliveryTracker.js';
import { navigateAfterArchive, useLeaveWhenArchivedElsewhere } from './lib/archiveNav.js';
import { PageNotFound } from './components/PageNotFound.js';
import { AppErrorBoundary } from './components/AppErrorBoundary.js';
import { NewChatRoute } from './routes/NewChatRoute.js';
import { JobsPaneRoute } from './routes/JobsPaneRoute.js';
import { TriagePaneRoute } from './routes/TriagePaneRoute.js';
import { InboxPaneRoute } from './routes/InboxPaneRoute.js';
import { PadsPaneRoute } from './routes/PadsPaneRoute.js';
import { ViewPositionSync } from './components/ViewPositionSync.js';
import { LifecycleRoute } from './routes/LifecycleRoute.js';
import { JobPaneRoute } from './routes/JobPaneRoute.js';
import { SettingsPaneRoute } from './routes/SettingsPaneRoute.js';
import { IndexRedirect } from './routes/IndexRedirect.js';
import { WelcomeRoute } from './routes/WelcomeRoute.js';
import { ConnectRoute } from './routes/ConnectRoute.js';
import { MenubarRoute, AUTO_CALL_KEY } from './routes/MenubarRoute.js';
import { VoiceOverlayRoute } from './routes/VoiceOverlayRoute.js';
import { SidebarWindowRoute } from './routes/SidebarWindowRoute.js';
import { TabWindowRoute } from './routes/TabWindowRoute.js';
import { focusPageSearch } from './lib/searchTarget.js';
import { useShortcuts, isChatViewPath } from './lib/shortcuts.js';
import { captureScreenForAgents } from './lib/captureScreen.js';
import { useShiftClickGuard } from './lib/shiftClickGuard.js';
import { useResponsiveShell } from './lib/responsiveShell.js';
import { useZenMode } from './lib/zenMode.js';
import { useSectionCounts } from './lib/sectionCounts.js';
import { useDocumentTitleSync } from './lib/documentTitle.js';
import { useFrontChatReport } from './lib/frontChat.js';
import { useChatStore, deriveBadge } from './stores/chatStore.js';
import { isHidden, isSnoozed } from './stores/types.js';
import { useAgentWorkingIndicator } from './lib/agentWorkingIndicator.js';
import { useSelectionStore } from './stores/selectionStore.js';
import { stepVisibleChat } from './lib/chatGroups.js';
import { useUiStore, SIDEBAR_MINI_WIDTH } from './stores/uiStore.js';
import { useMeetingStore } from './stores/meetingStore.js';
import { endMeeting } from './lib/meetingControl.js';
import { usePreferencesStore } from './stores/preferencesStore.js';

/** Files, Editor, Terminal and Browser shortcuts do nothing until Settings → Experimental features is on. */
function experimentalOn(): boolean {
  return usePreferencesStore.getState().preferences.experimentalFeatures;
}
import { focusedChatId, resolvePane, useLayoutStore } from './stores/layoutStore.js';
import { useVoiceStore } from './stores/voiceStore.js';
import { composerHotkeyDown, composerHotkeyUp } from './lib/composerMic.js';
import { api } from './api/rest.js';
import { useDiscardUnsentNewChats } from './lib/unsentNewChat.js';
import { CHAT_INDEX_STALE_EVENT, PatchWs, defaultWsUrl, setActiveWs } from './api/ws.js';
import {
  startVoiceNote,
  sendVoiceNote,
  cancelVoiceNote,
  releaseVoiceNoteHold,
  startCall,
  startVoiceCall,
} from './lib/voiceController.js';
import { getDesktopBridge } from './lib/desktopBridge.js';
import { initNotificationActionBridge } from './lib/notificationActionBridge.js';
import { useBatchWatcher } from './lib/batchNotifier.js';
import { useDesktopNavigation } from './lib/desktopNavigation.js';
import { setAppNavigate } from './lib/appNavigate.js';
import { startComponentTaskSync } from './lib/componentTasks.js';
import { useNotificationLevelSync } from './lib/useNotificationLevelSync.js';
import { failed } from './lib/errorCopy.js';
import { loadChatList, saveChatList } from './lib/chatListCache.js';
export function AppShell(): JSX.Element {
  // Batch mode (patch/todo.md § Features to add): watch the batch and notify
  // when all member chats are ready for review, or on the reminder interval.
  useBatchWatcher();
  // Manager per project/batch (patch/todo.md § Features to add): wake on the
  // interval or when an agent stops, and surface the decisions that need you.
  // spec/14 § Links and the web panel: a shift-click on an in-app link would
  // otherwise fall through to the browser and reload the single window.
  useShiftClickGuard();
  // spec/09 § `### desktop` — clicking a native toast opens the chat it came
  // from, and the tray's "Version & updates…" opens Settings. Main can only
  // raise the window; the routing has to happen here.
  useDesktopNavigation();
  useNotificationLevelSync();
  // spec/14 ## Layout → Narrow widths: auto-collapse the sidebar / close the
  // editor rail below their breakpoints so the shell never grows a
  // page-level horizontal scrollbar.
  useResponsiveShell();
  const zen = useZenMode();
  // A provider's CLI goes onto a host once the user has connected that provider.
  useInstallPickedProviders();
  const wsRef = useRef<PatchWs | null>(null);
  const sidebarCollapsed = useUiStore((s) => s.sidebarCollapsed);
  const setSidebarCollapsed = useUiStore((s) => s.setSidebarCollapsed);
  const sidebarWidth = useUiStore((s) => s.sidebarWidth);
  const sidebarMini = useUiStore((s) => s.sidebarMini);
  const setSidebarWidth = useUiStore((s) => s.setSidebarWidth);
  const resetSidebarWidth = useUiStore((s) => s.resetSidebarWidth);
  const setChannelsOpen = useUiStore((s) => s.setChannelsOpen);
  const setArchivedOpen = useUiStore((s) => s.setArchivedOpen);
  const setCheatSheetOpen = useUiStore((s) => s.setCheatSheetOpen);
  const navigate = useNavigate();
  useEffect(() => {
    setAppNavigate(navigate);
    return () => setAppNavigate(null);
  }, [navigate]);
  // Optional component downloads on any host show in the bell (spec/09).
  useEffect(() => startComponentTaskSync(), []);
  const location = useLocation();
  // A chat the new-chat screen created and the user left empty is deleted
  // (spec/14 § New chat drafts).
  useDiscardUnsentNewChats();
  const activeChatId = useChatStore((s) => s.activeChatId);
  useAgentWorkingIndicator();
  useLeaveWhenArchivedElsewhere(navigate);
  const hydrate = useChatStore((s) => s.hydrate);
  const pushError = useUiStore((s) => s.pushError);

  // The account feed could not continue from what this device holds
  // (spec/03 § Account feed): reload the chat index.
  const queryClient = useQueryClient();
  useEffect(() => {
    const reload = (): void => void queryClient.invalidateQueries({ queryKey: ['chats'] });
    window.addEventListener(CHAT_INDEX_STALE_EVENT, reload);
    return () => window.removeEventListener(CHAT_INDEX_STALE_EVENT, reload);
  }, [queryClient]);

  // Device copy (spec/05 § Loading): paint the list from this device before any
  // network call, and keep the copy current from the store once the server's
  // list has landed. `seedFromDeviceCopy` does nothing after the server speaks.
  useEffect(() => {
    let cancelled = false;
    void loadChatList().then((rows) => {
      if (!cancelled && rows) useChatStore.getState().seedFromDeviceCopy(rows);
    });
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = useChatStore.subscribe((state, prev) => {
      if (!state.hydrated || state.chats === prev.chats) return;
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(
        () => void saveChatList(Object.values(useChatStore.getState().chats)),
        1000,
      );
    });
    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
      unsubscribe();
    };
  }, []);

  // Cold-start: GET /api/chats → hydrate sidebar BEFORE the WS arrives.
  const { error: chatsError, isSuccess: chatsLoaded } = useQuery({
    queryKey: ['chats'],
    queryFn: async () => {
      const r = await api.listChats();
      hydrate(
        r.chats.map((c) => ({
          chatId: c.chatId,
          name: c.name,
          hostId: c.hostId,
          permissionMode: c.permissionMode,
          // G2-d4: the daemon-captured first-message snippet — lets the sidebar
          // label unnamed/archived rows distinctly even when several share a
          // folder basename.
          preview: c.preview,
          // patch/todo.md — `/goal`: the chat's goal, shown at the top of the
          // chat. Carried on cold-start so it's visible before the live WS.
          goal: c.goal,
          // patch/todo.md — Reminders: the chat's reminder, shown at the top of
          // the chat. Carried on cold-start so it's visible before the live WS.
          reminder: c.reminder,
          // spec/02 § Self-wake: the chat's pending wake, so the wake bar (with
          // its countdown) is up on cold-start rather than only after the next
          // live chat.state.
          pendingWake: c.pendingWake,
          folder: c.folder,
          status: c.status,
          pinned: c.pinned,
          pinnedAt: c.pinnedAt,
          disabled: c.disabled,
          lastUpdated: c.lastUpdated,
          lastUserActivity: c.lastUserActivity,
          jobId: c.jobId,
          // spec/02 § Background task completions — a chat can cold-start idle
          // with a background command still running, and the next live
          // `chat.state` only comes when something changes. `null` here is the
          // server saying it does not know, and stays unknown.
          backgroundTasks: c.backgroundTasks,
          runningAgents: c.runningAgents,
          // spec/05 § Chat status: the server's status, so a cold start draws
          // the same badge the live stream does.
          ...(c.chatStatus ? { chatStatus: c.chatStatus } : {}),
          // spec/04 § Hidden. Nothing in this snapshot is hidden, and saying so
          // clears a stale `true` on a chat that was shown from another surface.
          hidden: c.hidden,
        })),
      );
      return r;
    },
  });

  // The snapshot above leaves snoozed chats out; the sidebar folds them into
  // their project, so they follow it in (after it, because hydrate replaces).
  // With both in, the device copy is pruned to them.
  const { error: snoozedError } = useQuery({
    queryKey: ['chats-snoozed'],
    queryFn: async () => {
      await loadSnoozedChats();
      await pruneDeviceCopy();
      return true;
    },
    enabled: chatsLoaded,
  });
  useEffect(() => {
    if (snoozedError) {
      pushError(`failed to load snoozed chats: ${(snoozedError as Error).message}`);
    }
  }, [snoozedError, pushError]);

  useEffect(() => {
    if (chatsError) {
      pushError(`failed to load chats: ${(chatsError as Error).message}`);
    }
  }, [chatsError, pushError]);

  // Cold-start: GET /api/chats/folders → the folder roster (spec/04 § Folders →
  // Folder roster). Separate from the chats query above because that one
  // excludes archived chats, so it cannot see a folder whose chats are ALL
  // archived — which is exactly the folder Recent projects has to keep offering
  // (Todoist: "archiving the last chat in a project makes the project disappear
  // from the sidebar"). One row per folder, so it stays cheap.
  const { error: folderRosterError } = useQuery({
    queryKey: ['chat-folders'],
    queryFn: async () => {
      const r = await api.listChatFolders();
      // NO FALLBACK: a response without a `folders` array is a broken server,
      // not an empty roster. Throwing routes it to the toast below; coercing it
      // to `[]` would silently render the very bug this roster exists to fix.
      if (!Array.isArray(r.folders)) {
        throw new Error(`malformed folder roster: ${JSON.stringify(r)}`);
      }
      useChatStore.getState().setFolderRoster(r.folders);
      return r;
    },
  });

  useEffect(() => {
    // NO FALLBACK — a roster that failed to load is a visibly short Recent
    // projects list, so say so rather than quietly rendering the stale one.
    if (folderRosterError) {
      pushError(`failed to load projects: ${(folderRosterError as Error).message}`);
    }
  }, [folderRosterError, pushError]);

  // Cold-start + live refresh of the sidebar's section counts (spec/04
  // § Section counts). Shared with the dev harness so the e2e suite drives the
  // same code path.
  useSectionCounts();
  // App Updates: "should show which workspace I am in somewhere" — the window
  // title carries the active chat's folder so Cmd+` / Mission Control / the
  // Dock / browser tabs can tell Patch windows apart without clicking into
  // each one (see lib/documentTitle.ts).
  useDocumentTitleSync();
  useFrontChatReport();

  // The account preferences the voice layer reads without an await — the
  // address word a quiet call gates utterances on (spec/07 § Session modes).
  // Settings re-reads them on its own poll; this is the boot load, so a call
  // opened before Settings was ever visited still carries the right word.
  useEffect(() => {
    void usePreferencesStore
      .getState()
      .load()
      .catch((e: Error) => pushError(`failed to load settings: ${e.message}`));
  }, [pushError]);

  // Clear transient toasts on route change so a stale error does not persist
  // across navigations until manually dismissed. Toasts also auto-expire on a timer (uiStore) as a backstop.
  useEffect(() => {
    useUiStore.getState().clearToasts();
    // Zen is one open chat: landing anywhere else (a notification, a link)
    // leaves it rather than stranding a page with no navigation.
    if (!/^\/chats\/(?!new$)[^/]+$/.test(location.pathname)) {
      useUiStore.getState().setZenMode(false);
    }
  }, [location.pathname]);

  // Open the WS once.
  useEffect(() => {
    const ws = new PatchWs(defaultWsUrl());
    wsRef.current = ws;
    setActiveWs(ws);
    ws.connect();
    return () => {
      ws.close();
      wsRef.current = null;
      setActiveWs(null);
    };
  }, []);

  // spec/09 § Chat completion — tell the server which chat THIS surface has
  // open, independent of voice: the chat-completion / awaiting-permission
  // doorbell withholds its desktop toast from a surface already looking at
  // the chat that just settled. `null` clears it (sidebar-only view, or no
  // chat open at all). Best-effort — the socket may not be OPEN yet on first
  // mount, and a fresh connect resends the current focus itself once
  // authenticated (`ws.ts`'s `auth.ok` handler), so nothing is lost.
  useEffect(() => {
    try {
      wsRef.current?.send({ type: 'chat.focus_change', chatId: activeChatId });
    } catch {
      /* not connected yet; auth.ok resend catches up */
    }
  }, [activeChatId]);

  // Auto-open a voice call requested from the browser menu-bar surface. The
  // `/app/menubar` bare route has no overlay, so its phone control navigates
  // the full app to the target chat and stashes the intent in sessionStorage
  // (spec/07 ## Overlay surfaces: menu-bar phone → voice-call overlay).
  useEffect(() => {
    let pending: string | null = null;
    try {
      pending = sessionStorage.getItem(AUTO_CALL_KEY);
      if (pending) sessionStorage.removeItem(AUTO_CALL_KEY);
    } catch {
      /* storage unavailable */
    }
    if (pending && !useVoiceStore.getState().call) {
      void startCall(pending);
    }
  }, []);

  // Electron bridge: the desktop shell's ⌃Space global hotkey and menu-bar
  // phone control fire IPC into the renderer (preload exposes onStartVoiceNote
  // / onStartVoiceCall). Wire them to the same controller the in-app gestures
  // use. No-ops in the browser where window.patch is undefined.
  useEffect(() => {
    const bridge = getDesktopBridge();
    if (!bridge) return;
    const offs: Array<() => void> = [];
    const resolveThread = (thread: string): string | undefined => {
      if (thread === 'manager') return SPECIAL_THREAD_IDS.manager;
      return useChatStore.getState().chats[thread] ? thread : undefined;
    };
    if (bridge.onStartVoiceNote) {
      offs.push(
        bridge.onStartVoiceNote(({ thread }) => {
          const id = resolveThread(thread);
          if (id) void startVoiceNote(id, 'toggle');
        }),
      );
    }
    if (bridge.onStartVoiceCall) {
      offs.push(
        bridge.onStartVoiceCall(({ thread }) => {
          const id = resolveThread(thread);
          if (id) void startCall(id);
        }),
      );
    }
    // Meeting mode: the shell saw a call app open the mic (offer to start) or
    // let go of it (offer to end). The click on its toast is the consent.
    if (bridge.onMeetingSignal) {
      offs.push(
        bridge.onMeetingSignal(({ phase }) => {
          // Experimental: with experimental features off the shell's call detection is ignored.
          if (!usePreferencesStore.getState().preferences.experimentalFeatures) return;
          if (phase === 'ended') {
            const capturing = useMeetingStore.getState().capturingChatId;
            if (capturing) endMeeting(capturing);
            return;
          }
          // The invite starts the meeting in a new chat, never whichever one
          // happens to be open.
          if (useMeetingStore.getState().capturingChatId) return;
          useMeetingStore.getState().requestNewChatMeeting(true);
          navigate('/chats/new');
        }),
      );
    }
    return () => offs.forEach((off) => off());
  }, [navigate]);

  // spec/09 § Notification actions — wires the desktop shell's
  // `onNotificationSend` once: a Reply/Approve-Deny/question answer tapped on
  // a native toast is sent through the same guaranteed-delivery path the
  // composer and QuestionCard use. No-op in the browser.
  useEffect(() => {
    initNotificationActionBridge();
  }, []);

  // spec/16 § Timers and alarms — the desktop shell rings a timer natively when
  // its window is hidden; this hands it the timers and takes its Stop back.
  useEffect(() => initDesktopTimers(), []);

  // Electron bridge: the embedded web panel is a SIDE panel (spec/14 § Links
  // and the web panel). Main docks it to the right edge and tells the renderer
  // how wide it is; the app pads itself by exactly that width so the chat and
  // composer stay visible and usable beside it instead of being covered. 0 =
  // closed → the padding is removed entirely, restoring the full-width app.
  // The same width drives the floating divider below, so it tracks main's
  // pushes (a drag it started, a window resize keeping the same share) as well
  // as a resize this renderer itself just asked for.
  const [panelWidth, setPanelWidth] = useState(0);
  useEffect(() => {
    const bridge = getDesktopBridge();
    if (!bridge?.onPanelInset) return;
    const off = bridge.onPanelInset(({ width }) => {
      document.body.style.paddingRight = width > 0 ? `${width}px` : '';
      // Native panel draws above the page, so modals must stop at its edge.
      if (width > 0) document.documentElement.style.setProperty('--panel-inset', `${width}px`);
      else document.documentElement.style.removeProperty('--panel-inset');
      setPanelWidth(width);
    });
    return () => {
      off();
      document.body.style.paddingRight = '';
      document.documentElement.style.removeProperty('--panel-inset');
      setPanelWidth(0);
    };
  }, []);

  // Global voice-overlay keys (spec/07 ## Voice-input modes):
  //   - Esc cancels an in-flight voice note (no send) or ends a call.
  //   - ⏎ commits a TOGGLE-mode voice note (PTT commits on key/mouse release).
  useEffect(() => {
    function onKey(e: KeyboardEvent): void {
      const note = useVoiceStore.getState().note;
      // A note in flight owns these two keys wherever focus is — a text field
      // included (spec/07 ## Voice-input modes). The overlay carries no controls,
      // so bailing out on INPUT/TEXTAREA left it unendable and uncancellable
      // whenever a field had focus. The composer handles (and stops) the keys
      // itself when the caret is in it; this catches every other field.
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (!note && (tag === 'INPUT' || tag === 'TEXTAREA')) return;
      if (e.key === 'Escape') {
        if (note) {
          e.preventDefault();
          cancelVoiceNote();
        }
        return;
      }
      if (e.key === 'Enter' && note && note.gesture === 'toggle') {
        e.preventDefault();
        sendVoiceNote();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Global keyboard shortcuts. spec/14 § Discoverability — the chat-list
  // chords (prev/next chat, folders, jump-unread, archive, …) are scoped to
  // a chat view; this is the one place that fact is computed, off the same
  // `location` every route switch already re-renders on.
  const isChatView = isChatViewPath(location.pathname);
  useShortcuts(
    {
      onSearch: (chord) => focusPageSearch(chord),
      onNewChat: () => navigate('/chats/new'),
      onNewChatPicker: () => {
        // ⌘⇧N — same new-chat panel, but focus the editable folder pill so the
        // user picks the folder first (spec/14: "New chat with folder picker").
        navigate('/chats/new');
        // The route mounts async; focus the folder input once it is in the DOM.
        requestAnimationFrame(() => {
          const el = document.querySelector<HTMLInputElement>('[data-testid="new-chat-folder"]');
          el?.focus();
          el?.select();
        });
      },
      onJumpOldestUnread: () => {
        // ⌘J — jump to the OLDEST unread chat (a `done` or `permission` badge),
        // i.e. the one waiting longest. Only chats the sidebar draws in the
        // active list count: not archived, deleted, hidden or snoozed.
        const now = Date.now();
        const chats = Object.values(useChatStore.getState().chats).filter(
          (c) =>
            c.status !== 'archived' && c.status !== 'deleted' && !isHidden(c) && !isSnoozed(c, now),
        );
        const unread = chats
          .filter((c) => {
            const b = deriveBadge(c);
            return b === 'done' || b === 'permission';
          })
          .sort((a, b) => a.lastUpdated - b.lastUpdated);
        const target = unread[0];
        if (target) navigate(`/chats/${target.chatId}`);
        else pushError('no unread chats');
      },
      onPrevFolder: () => navigateFolder(-1, location, navigate),
      onNextFolder: () => navigateFolder(1, location, navigate),
      onJumpManager: () => {
        // Manager is the stable special thread — match by chatId, not the
        // host's lowercase folder/name (spec/06 ## Sidebar placement).
        const manager = useChatStore.getState().chats[SPECIAL_THREAD_IDS.manager];
        if (manager) navigate(`/chats/${manager.chatId}`);
      },
      onArchiveCurrent: () => {
        if (!activeChatId) return;
        const row = useChatStore.getState().chats[activeChatId];
        if (!row) return;
        const archived = row.status !== 'archived';
        // Archiving the chat you're on moves you to the next one (spec/04
        // § Lifecycle) — resolved before the flip, while it is still in the list.
        if (archived) navigateAfterArchive(navigate, [activeChatId]);
        useChatStore.getState().setArchived(activeChatId, archived);
        void api.archiveChat(activeChatId, archived).catch((e) => {
          useChatStore.getState().setArchived(activeChatId, !archived);
          pushError(failed('archive'), undefined, (e as Error).message);
        });
      },
      onFilePicker: () => {
        if (!experimentalOn()) return;
        // Group 20 fix DX-8: single-press ⌘P opens the picker directly — it
        // reads whichever chat's `files-recursive` index is cached, which
        // needs a Files tab open for this chat at least once; open it now,
        // not just the picker, same as before. With no chat focused it is the
        // host-wide ⌘P instead (spec/14 § File browser — open without a chat).
        if (!activeChatId) {
          useLayoutStore.getState().openTab({ kind: 'page', page: 'host-files' });
          useUiStore.getState().setFilePickerOpen(true);
          return;
        }
        useLayoutStore.getState().openTab({ kind: 'page', page: 'files', chatId: activeChatId });
        useUiStore.getState().setFilePickerOpen(true);
      },
      onDiffViewer: () => {
        if (!experimentalOn()) return;
        // ⌘' — G3-1: open the diff editor on the chat's MOST RECENT agent edit.
        if (!activeChatId) {
          pushError('no chat focused');
          return;
        }
        void openMostRecentEditDiff(activeChatId)
          .then((opened) => {
            if (opened) return;
            const diff = useUiStore.getState().pendingDiffByChat[activeChatId];
            if (diff) {
              const folder = useChatStore.getState().chats[activeChatId]?.folder ?? '';
              useLayoutStore.getState().openTab({
                kind: 'file',
                chatId: activeChatId,
                path: relativeToChatFolder(folder, diff.filePath),
              });
              return;
            }
            pushError('no recent diff to open');
          })
          .catch((err) => pushError(`editor: ${(err as Error).message}`));
      },
      onVoiceHoldStart: (at) => {
        // The dictate chord dictates into the composer on screen, exactly like
        // its mic button (lib/composerMic.ts): the new-chat screen's composer is
        // registered as 'new'. With no such composer it is a press-and-hold voice
        // note (mode 1, PTT gesture: release sends) to the open chat — or, on a
        // page with no chat (settings, jobs, …), to Manager, so the chord works
        // from anywhere in the app.
        if (composerHotkeyDown(activeChatId ?? 'new', at)) return;
        const target =
          activeChatId ?? useChatStore.getState().chats[SPECIAL_THREAD_IDS.manager]?.chatId;
        if (target) void startVoiceNote(target, 'ptt');
      },
      onVoiceHoldEnd: (heldMs, at) => {
        if (composerHotkeyUp(at)) return;
        // A real press-and-hold commits on release; a chord tap opens a sustained
        // session instead (spec/07 ## Voice-input modes — mode 1).
        releaseVoiceNoteHold(heldMs);
      },
      onGlobalVoiceStart: () => {
        // ⌃Space held — global hotkey, target = Manager (spec/07 ## Overlay
        // surfaces — placement summary).
        const manager = useChatStore.getState().chats[SPECIAL_THREAD_IDS.manager];
        if (manager) void startVoiceNote(manager.chatId, 'ptt');
      },
      onGlobalVoiceEnd: (heldMs) => {
        releaseVoiceNoteHold(heldMs);
      },
      onToggleSidebar: () => setSidebarCollapsed(!sidebarCollapsed),
      onToggleZen: () => {
        const ui = useUiStore.getState();
        // Zen is one open chat: only a chat can enter it, any page can leave it.
        if (ui.zenMode || /^\/chats\/(?!new$)[^/]+$/.test(location.pathname)) {
          ui.setZenMode(!ui.zenMode);
        }
      },
      onToggleChannels: () => {
        const cur = useUiStore.getState().channelsOpen;
        setChannelsOpen(!cur);
      },
      onToggleArchived: () => {
        const cur = useUiStore.getState().archivedOpen;
        setArchivedOpen(!cur);
      },
      onPrevChat: () => {
        if (!useUiStore.getState().zenMode) navigateChat(-1, location, navigate);
      },
      onNextChat: () => {
        if (!useUiStore.getState().zenMode) navigateChat(1, location, navigate);
      },
      onCheatSheet: () => {
        const cur = useUiStore.getState().cheatSheetOpen;
        setCheatSheetOpen(!cur);
      },
      onToggleEditor: () => {
        if (!experimentalOn()) return;
        // ⌥E — spec/14 § Panes and tabs: the editor rail is gone, so this
        // toggles the active chat's Files tab (open/focus, or close if it's
        // already the focused tab) rather than a docked rail.
        if (!activeChatId) return;
        useLayoutStore.getState().toggleTab({ kind: 'page', page: 'files', chatId: activeChatId });
      },
      onCaptureScreen: () => {
        const ui = useUiStore.getState();
        captureScreenForAgents(location.pathname)
          .then(() => ui.pushNotice('Screen captured for agents'))
          .catch((err: unknown) =>
            ui.pushError('Could not capture this screen', undefined, (err as Error).message),
          );
      },
      onToggleTerminal: () => {
        if (!experimentalOn()) return;
        // ⌃` — spec/14 § Terminal. Only meaningful on a live chat: a terminal
        // tab is rooted at that chat's folder, so there is nothing to toggle
        // elsewhere.
        const chatId = currentChatId(location);
        if (chatId === null || chatId === 'new') return;
        useLayoutStore.getState().toggleTab({ kind: 'terminal', chatId });
      },
      onFileBrowser: () => {
        if (!experimentalOn()) return;
        // ⌘⇧' — G3-8: open the per-chat file browser, or the host-wide one
        // when no chat is focused (spec/14 § File browser — open without a chat).
        if (!activeChatId) {
          useLayoutStore.getState().openTab({ kind: 'page', page: 'host-files' });
          return;
        }
        useLayoutStore.getState().toggleTab({ kind: 'page', page: 'files', chatId: activeChatId });
      },
      onSearchInFiles: () => {
        if (!experimentalOn()) return;
        // ⌘⇧F — search in files (spec/14 § File browser). The chat's own tree
        // has no search UI (an arbitrary host directory can be huge in a way a
        // chat's folder isn't, so that UI is host-browser only) — from a chat
        // this opens the host browser rooted at the chat's OWN folder first.
        const row = activeChatId ? useChatStore.getState().chats[activeChatId] : null;
        if (row) {
          useUiStore.getState().setHostBrowse({
            hostId: row.hostId,
            path: row.folder,
            openFile: null,
            draft: null,
            version: null,
          });
        }
        useLayoutStore.getState().openTab({ kind: 'page', page: 'host-files' });
        useUiStore.getState().setSearchInFilesOpen(true);
      },
      onCloseTab: () => {
        const layout = useLayoutStore.getState();
        const pane = resolvePane(layout.root, layout.activePaneId);
        if (pane.activeTabId) layout.closeTab(pane.id, pane.activeTabId);
        // Nothing left to close: the chord is already claimed from the OS, so
        // close the window ourselves (the desktop shell hides it).
        else window.close();
      },
      onPrevTab: () => useLayoutStore.getState().cycleActiveTab(-1),
      onNextTab: () => useLayoutStore.getState().cycleActiveTab(1),
      onSplitPane: () => {
        const layout = useLayoutStore.getState();
        layout.splitActivePane(layout.activePaneId, 'right');
      },
    },
    { isChatView },
  );

  // Group 20 fix-2: /menubar and /voice-overlay are bare routes — no
  // sidebar, no panes. The Electron tray-popover and voice-overlay windows
  // load these paths directly. /sidebar-window (spec/14 § New windows) joins
  // them: the sidebar detached into its own window has no pane area either.
  // /tab-window (spec/14 § Panes and tabs — "detach into its own window")
  // joins them too: one tab popped out into its own window has no sidebar —
  // just `PaneArea` filling the window with that single tab.
  const path = location.pathname;
  const isBareRoute =
    path === '/menubar' ||
    path === '/voice-overlay' ||
    path === '/sidebar-window' ||
    path === '/tab-window' ||
    path === '/welcome' ||
    path === '/connect';

  if (isBareRoute) {
    return (
      <div className="app-shell bare" data-testid="app-shell-bare">
        <Routes>
          <Route path="/menubar" element={<MenubarRoute />} />
          <Route path="/voice-overlay" element={<VoiceOverlayRoute />} />
          <Route path="/sidebar-window" element={<SidebarWindowRoute />} />
          <Route path="/tab-window" element={<TabWindowRoute ws={wsRef.current} />} />
          <Route path="/welcome" element={<WelcomeRoute />} />
          <Route path="/connect" element={<ConnectRoute />} />
        </Routes>
      </div>
    );
  }

  return (
    <div className={`app-shell${zen ? ' zen' : ''}`} data-testid="app-shell">
      <OfflineBanner />
      <TimersBar />
      <CardsBar />
      <ViewPositionSync ws={wsRef.current} />
      {/* App-level, not per-chat: the WS can be connected while every daemon
          is offline, and that is just as true on Jobs/Settings/New chat as it
          is inside an open chat (Patch Updates: "a bar when something not
          connected on main screen"). Rendering it once here, instead of inside
          ChatRoute, means it is never missing on the screens that aren't a
          chat, and never doubled on the ones that are. */}
      <HostOfflineBanner newChat={location.pathname === '/chats/new'} />
      {/* The one update prompt: a newer shell build or page is ready and
          waiting to be asked. Renders nothing until one is. */}
      <UpdateBanner />
      <MeetingDetectionBanner />
      {/* A sustained voice session takes a strip IN FLOW at the top of the
          shell — it pushes the app down rather than floating over it, and says
          what the open line is doing in either mode (spec/07 § Session
          modes). */}
      <VoiceBar />
      <div className={`three-col ${sidebarCollapsed ? 'sidebar-collapsed' : ''}`}>
        {sidebarCollapsed || zen ? null : sidebarMini ? <MiniSidebar /> : <Sidebar />}
        <SidebarBackdrop />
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
        <AppErrorBoundary resetKey={location.pathname}>
          <Routes>
            <Route path="/" element={<IndexRedirect />} />
            <Route path="/chats/new" element={<NewChatRoute ws={wsRef.current} />} />
            <Route path="/chats/:chatId" element={<ChatPaneRoute ws={wsRef.current} />} />
            <Route path="/pads" element={<PadsPaneRoute ws={wsRef.current} mode="list" />} />
            <Route path="/pads/new" element={<PadsPaneRoute ws={wsRef.current} mode="new" />} />
            <Route path="/pads/:id" element={<PadsPaneRoute ws={wsRef.current} mode="open" />} />
            <Route path="/triage" element={<TriagePaneRoute ws={wsRef.current} />} />
            <Route path="/inbox" element={<InboxPaneRoute ws={wsRef.current} />} />
            <Route path="/jobs" element={<JobsPaneRoute ws={wsRef.current} />} />
            <Route path="/jobs/new" element={<JobPaneRoute ws={wsRef.current} />} />
            <Route path="/jobs/:id" element={<JobPaneRoute ws={wsRef.current} />} />
            <Route path="/lifecycle/:kind" element={<LifecycleRoute />} />
            <Route path="/settings/*" element={<SettingsPaneRoute ws={wsRef.current} />} />
            <Route path="*" element={<PageNotFound />} />
          </Routes>
        </AppErrorBoundary>
        {/* AFTER the routes, not beside the sidebar: on an overlay title bar
            the chevron is a `no-drag` hole inside `.chat-head`'s drag region,
            and Electron folds app regions in DOCUMENT order — a hole that
            comes before the drag rect it sits in is painted over by it, and
            the click starts a window move instead (spec/05 § Window chrome;
            desktop scripts/smoke-drag-regions.cjs). */}
        {zen ? null : <SidebarExpandButton />}
        {/* The Tools sidebar's own column. It renders null unless a chat has
            it open, so it costs nothing the rest of the time. */}
        {zen ? null : <ToolsPanel />}
        {/* spec/14 § Side threads panel — docked panels live inside their
            chat's tab (PaneArea); this arms new-thread opening and hosts the
            popped-out floating window. */}
        <SideThreadsReconciler />
        {zen ? null : <SideThreadsPanel floating />}
      </div>
      {/* The web panel is a native Electron view outside this DOM (spec/14 §
          Links and the web panel), so its divider can't be a flex sibling like
          the sidebar's or the editor rail's — it floats at the boundary of the
          `paddingRight` inset above, fixed to the window. Dragging it tells
          main to resize the real views; the resulting `patch:panel-inset`
          echo (onPanelInset above) is what moves it and the padding together. */}
      {panelWidth > 0 ? (
        <ColumnDivider
          side="right"
          width={panelWidth}
          onResize={(next) => getDesktopBridge()?.resizePanel?.(next)}
          onReset={() => getDesktopBridge()?.resetPanelWidth?.()}
          testId="panel-divider"
          className="panel-divider"
          style={{ right: panelWidth }}
        />
      ) : null}
      <IncomingCallBanner
        onAccept={(callId, chatId) => acceptCall(wsRef.current, callId, chatId, navigate)}
        onDismiss={(callId) => dismissCall(wsRef.current, callId)}
      />
      <SignInApprovalPrompt />
      <TimeZoneOffer />
      <VoiceNoteOverlay />
      <VoicePermissionBanner
        onRespond={(requestId, approve) => {
          try {
            const perm = useVoiceStore.getState().permission;
            if (!perm || perm.requestId !== requestId) {
              throw new Error(`no voice permission for request ${requestId}`);
            }
            permissionDeliveryTracker.send(
              {
                type: 'chat.permission_response',
                chatId: perm.chatId,
                requestId,
                approve,
                decision: approve ? 'approve' : 'deny',
              },
              (event) => wsRef.current?.send(event),
            );
            // Tapping Approve/Deny on the in-voice banner must resolve the
            // SAME pending request the inline message-list card shows — not
            // just dismiss the banner. Optimistically flip the inline card
            // (the host's `chat.permission_response` echo settles it too,
            // and resolvePermission is idempotent), mirroring the inline and
            // right-rail tap paths. The voiceStore permission carries the
            // chatId since the banner only forwards requestId/approve.
            useChatStore
              .getState()
              .resolvePermission(perm.chatId, requestId, approve ? 'approve' : 'deny');
          } catch (e) {
            pushError(failed('permission send'), undefined, (e as Error).message);
          }
        }}
      />
      <ShortcutCheatSheet />
      <GettingStarted />
      <ConnectionDiagnosticsGate />
      <ErrorToasts />
      <SnoozeSheet />
      <ConfirmModal />
      <SpeechSetupModal />
      <FeatureSetupModal />
      <PromptModal />
      <TooltipHost />
    </div>
  );
}

/** The chat the user is on: the focused pane's chat, else the URL's. */
function currentChatId(location: { pathname: string }): string | null {
  const layout = useLayoutStore.getState();
  return (
    focusedChatId(layout.root, layout.activePaneId) ??
    location.pathname.match(/\/chats\/([^/]+)/)?.[1] ??
    null
  );
}

function navigateChat(
  delta: number,
  location: { pathname: string },
  navigate: (to: string) => void,
): void {
  // The sidebar publishes the order it draws; stepping through anything else
  // lands on chats the user cannot see (hidden, snoozed, collapsed).
  const order = useSelectionStore.getState().order;
  const next = stepVisibleChat(order, currentChatId(location), delta);
  if (next) navigate(`/chats/${next}`);
}

/**
 * ⌘⇧↑ / ⌘⇧↓ — jump to the first chat row of the previous / next folder
 * section. Folder order mirrors the sidebar: folders ranked by most-recent
 * activity. Archived and special threads are not part of the folder list.
 */
function navigateFolder(
  delta: number,
  location: { pathname: string },
  navigate: (to: string) => void,
): void {
  const chats = Object.values(useChatStore.getState().chats).filter(
    (c) =>
      c.status !== 'archived' &&
      !c.pinned &&
      c.chatId !== SPECIAL_THREAD_IDS.manager &&
      c.chatId !== SPECIAL_THREAD_IDS.speakers &&
      c.folder,
  );
  if (chats.length === 0) return;
  const byFolder = new Map<string, typeof chats>();
  for (const c of chats) {
    const list = byFolder.get(c.folder) ?? [];
    list.push(c);
    byFolder.set(c.folder, list);
  }
  // Folders ordered by most-recent activity (matches Sidebar.groupChats).
  const folders = Array.from(byFolder.entries())
    .map(([folder, rows]) => ({
      folder,
      rows: [...rows].sort((a, b) => b.lastUpdated - a.lastUpdated),
      maxAt: Math.max(...rows.map((r) => r.lastUpdated), 0),
    }))
    .sort((a, b) => b.maxAt - a.maxAt);
  /* v8 ignore next -- defensive only: `chats` (filtered above, `chats.length === 0` already returned) only keeps rows with a truthy `c.folder`, so `byFolder` always gains at least one entry and `folders` can never be empty here. */
  if (folders.length === 0) return;
  const currentId = currentChatId(location);
  const current = currentId ? useChatStore.getState().chats[currentId] : undefined;
  const curIdx = current ? folders.findIndex((f) => f.folder === current.folder) : -1;
  let nextIdx: number;
  if (curIdx < 0) nextIdx = delta > 0 ? 0 : folders.length - 1;
  else nextIdx = (curIdx + delta + folders.length) % folders.length;
  const target = folders[nextIdx]?.rows[0];
  if (target) navigate(`/chats/${target.chatId}`);
}

function acceptCall(
  ws: PatchWs | null,
  callId: string,
  chatId: string,
  navigate: (to: string) => void,
): void {
  ws?.send({ type: 'chat.call_response', callId, response: 'accept' });
  // The reason the agent rang opens the call (spec/07 § Agent-initiated voice).
  const incoming = useVoiceStore.getState().incomingCall;
  const callReason = incoming?.callId === callId ? incoming.message : undefined;
  useVoiceStore.getState().setIncoming(null);
  navigate(`/chats/${chatId}`);
  // Accept → open the voice-call overlay (spec/14 ## Manager incoming-call UX:
  // "Accept → opens Manager voice session"). The controller mints a voice-call
  // token and opens the audio WSS for the agent-initiated call.
  void startVoiceCall(chatId, 'call', undefined, callReason ? { callReason } : {});
}

function dismissCall(ws: PatchWs | null, callId: string): void {
  ws?.send({ type: 'chat.call_response', callId, response: 'decline' });
  useVoiceStore.getState().setIncoming(null);
}
