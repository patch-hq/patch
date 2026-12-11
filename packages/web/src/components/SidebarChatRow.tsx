// One chat row of the sidebar: its status, title, hover tools and right-click menu.

import { hrefOf } from '../layout/url.js';
import { leaveChats } from '../lib/leaveChats.js';
import { openClicks, openItems } from '../lib/useOpenable.js';
import { refDragSource } from './useTabDrag.js';
import { visibleChatIds } from '../model/select.js';
import type { Ref } from '../model/types.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { renameChat, deleteChat } from './chatActions.js';
import { bulkContextItems } from './SidebarSelection.js';
import { formatDateTime } from '../lib/formatDateTime.js';
import type { DragEvent, JSX, MouseEvent as ReactMouseEvent } from 'react';
import { memo, useEffect, useRef, useState } from 'react';
import {
  Pin,
  Mic,
  Archive,
  Copy,
  Pencil,
  PackageOpen,
  RotateCcw,
  Compass,
  Clock,
  Eye,
  EyeOff,
  Ear,
  Phone,
  Target,
  MailOpen,
  Check,
} from 'lucide-react';
import { CloseIcon, DeleteIcon } from './icons.js';
import {
  chatStatusLabel,
  isSnoozeUntilComplete,
  errorCopy,
  formatWakeAt,
  rowBack,
  snoozeStateLine,
  SPECIAL_THREAD_IDS,
} from '@patch/wire';
import { StatusBadge } from './StatusBadge.js';
import { CONNECT_PATH } from './ClaudeDisconnectedBanner.js';
import { useChatStore } from '../stores/chatStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { useSelectionStore } from '../stores/selectionStore.js';
import { useVoiceStore } from '../stores/voiceStore.js';
import { useComposerAttachmentStore } from '../stores/composerAttachmentStore.js';
import { filesFromDataTransfer } from '../lib/dropFiles.js';
import { api, ApiError } from '../api/rest.js';
import { duplicateChat } from '../lib/duplicateChat.js';
import { isSnoozed, type ChatRow, type DisplayBadge } from '../stores/types.js';
import { Link } from 'react-router-dom';
import { isAskOutstanding, pressAskDone, pressAskReject } from '../lib/askDone.js';
import { deriveChatTitle } from '../lib/chatTitle.js';
import { moveToTaskItem, tasksOn as tasksOnNow } from './taskMenu.js';
import { chatName, snooze, snoozeUntilDone } from '../lib/snoozeApply.js';
import { chosenNow, currentChoices } from '../lib/snoozePresets.js';
import { useAmbiguousHostLabel } from '../lib/hostLabel.js';
import { stripMarkdown } from '../lib/stripMarkdown.js';
import {
  startVoiceNote,
  sendVoiceNote,
  promoteNoteToToggle,
  startCall,
  startVoiceCall,
  endVoiceCall,
} from '../lib/voiceController.js';
import { ContextMenu, useContextMenu, type ContextMenuItem } from './ContextMenu.js';
import { useChatBadge } from './ChatStatusBadge.js';

// How long a row's badge must be QUIET before we show its new value.
const BADGE_SETTLE_MS = 250;

// Settle the derived badge. On reconnect (WS replay + the `['chats']` React
// Query refetch racing each other) a row's `activity` can flip through a
// stale/transient value before landing on its real one — the badge would
// otherwise visibly flick, e.g. through `working`, on every reconnect even
// though nothing the user cares about changed. Hold the displayed badge
// steady until it has been quiet for BADGE_SETTLE_MS, same approach as
// mobile's `useSettledPreview` (apps/mobile/src/components/ChatRow.tsx) for
// the analogous reconnect-replay flicker on message previews.
function useSettledBadge(row: ChatRow): DisplayBadge {
  const target = useChatBadge(row)!;
  const [shown, setShown] = useState(target);
  useEffect(() => {
    if (target === shown) return;
    const t = setTimeout(() => setShown(target), BADGE_SETTLE_MS);
    return () => clearTimeout(t);
  }, [target, shown]);
  return shown;
}

export const ChatRowView = memo(function ChatRowView({
  row,
  pinned,
  special,
  archived,
  deleted,
  snoozed,
  hidden,
  automations,
  project,
  seq,
  matchLine,
  onOpened,
}: {
  row: ChatRow;
  /** Search results (spec/14 § Chat search): open at the matched message, not just the chat. */
  seq?: number;
  /** Search results: the matched snippet, drawn as the row's secondary line. */
  matchLine?: JSX.Element | null;
  /** Search results: called when the row opens its chat, to clear the search. */
  onOpened?: () => void;
  /** Project name shown under the title when rows are grouped by status. */
  project?: string;
  pinned?: boolean;
  special?: boolean;
  /** Expanded archived rows are NOT greyed (spec/14 ## Greying rules). */
  archived?: boolean;
  /** Rows in the Deleted section — show a Restore action instead of archive. */
  deleted?: boolean;
  /** Rows in the Snoozed section — show the wake time + an Unsnooze control. */
  snoozed?: boolean;
  /** Rows in the Hidden section — show an Unhide control (spec/04 § Hidden). */
  hidden?: boolean;
  /**
   * True while this chat is archived but held in place (the undo window): the
   * row stays drawn, greyed, with an Undo chip in place of the archive chip.
   */
  /** The archive chip was clicked — hold this chat's row in place. */
  /** Release the hold: Undo was clicked, or the archive failed. */
  /**
   * Rows in the Automations section (spec/14 § Sidebar) — a duplicate view of
   * a chat that also lives elsewhere (often Hidden), not a distinct list
   * of its own, so it never takes part in multi-select.
   */
  automations?: boolean;
}): JSX.Element {
  // Includes the unread-notification lift (spec/09 § Notification log), shared
  // with every other surface through `useChatBadge`.
  const badge = useSettledBadge(row);
  const goalMet = row.goal === null && row.lastGoal?.outcome === 'met';
  const hostLabel = useAmbiguousHostLabel(row);
  // The server's status in words (spec/05 § Chat status), shared with the phone and the CLI.
  const serverLabel = chatStatusLabel(row.chatStatus);
  // Grouped by status (the only time `project` is passed), a Failed row already
  // sits under the Failed heading, so the row doesn't say it again.
  const statusLabel =
    serverLabel &&
    !special &&
    !archived &&
    !deleted &&
    !(project !== undefined && serverLabel.kind === 'failed')
      ? serverLabel
      : null;
  const ref: Ref = { kind: 'chat', chatId: row.chatId };
  const clicks = openClicks(ref, 'here', seq);
  // Lit while any visible tab shows this chat. A boolean, so a switch re-renders two rows, not all.
  const active = useLayoutStore((s) => visibleChatIds(s).includes(row.chatId));
  // Stable and context-free: a row must not re-render just because the location changed.
  const menu = useContextMenu();
  // Multi-select (spec/14 § Sidebar → Selecting multiple rows). Only ordinary
  // list rows take part: special threads, and the Archived/Deleted/Automations
  // sections, aren't things you bulk-archive.
  const selectable = !special && !archived && !deleted && !snoozed && !hidden && !automations;
  // A working-mode session open ON THIS ROW's chat — the control then ends it.
  const handsFreeOpen = useVoiceStore(
    (s) => s.call !== null && s.call.chatId === row.chatId && s.call.mode === 'hands-free',
  );
  const isSelected = useSelectionStore((s) => s.selected.includes(row.chatId));
  // spec/04 § Name: title is the AI-generated name; until it lands, the folder
  // basename, then "New chat" (never the raw ULID or first message).
  // The sidebar shows PLAIN text — strip markdown so a reply full of `**`, `|`,
  // `#` etc. doesn't render as raw syntax in the title/preview.
  // The Manager special row always reads as a clean, capitalized "Manager"
  // rather than the host's lowercase folder-name, so its identity is legible.
  const title = special ? 'Manager' : stripMarkdown(deriveChatTitle(row.name));
  // Updates/todo: the message-snippet preview is dropped from the main chat
  // list — ordinary rows read as the AI title alone. The snippet is only kept
  // where a row would otherwise be unidentifiable: archived rows, which have no
  // live title and which the archived filter matches on. Everywhere else there
  // is no secondary line.
  const rawPreview = archived ? row.preview : null;
  const preview = rawPreview ? stripMarkdown(rawPreview) : null;
  // spec/04 § Snooze → Back: a chat back from a snooze says what it did.
  const back = snoozed || archived || deleted || hidden ? null : rowBack(row);
  const stateLine =
    !snoozed && row.snoozeShown && isSnoozed(row) ? snoozeStateLine(row.snoozedUntil!) : null;
  const cls = [
    'sb-row',
    pinned ? 'pinned' : '',
    special ? 'special' : '',
    // spec/06 § Disabled — a turned-off special thread greys out in the
    // sidebar the same way an archived row does, so it reads as "off" at a
    // glance rather than looking like every other live thread.
    row.disabled && row.chatId !== SPECIAL_THREAD_IDS.manager ? 'is-thread-disabled' : '',
    // A deleted row has no `.row-tools` (its only action is the inline Restore
    // inside `.row-when`), so it opts OUT of the hover overlay that hides the
    // time under the tools — spec/14 § Row tools.
    deleted || snoozed || hidden ? 'deleted' : '',
    active ? 'active' : '',
    isSelected ? 'selected' : '',
    badge === 'read' && !archived ? 'is-read' : '',
    statusLabel ? `is-state state-${statusLabel.kind}` : '',
  ]
    .filter(Boolean)
    .join(' ');

  // Voice-note gesture disambiguation (spec/07 ## Voice-input modes — mode 1):
  // a quick TAP and a press-and-HOLD share the same control but mean different
  // things. We start a PTT note on press; on release within TAP_MS it was a tap
  // → promote to a sustained toggle session (⏎ sends / Esc cancels). A longer
  // hold stays PTT → release sends. A second tap while already in a toggle
  // session sends it.
  const TAP_MS = 250;
  const pressAt = useRef<number | null>(null);

  // The row's management actions. Each is a plain no-argument function so the
  // hover tool and the right-click menu item run exactly the same code — the
  // two affordances can never drift apart into two behaviours.
  function applyArchive(): void {
    const next = !archived; // archived rows un-archive; active rows archive.
    if (next) leaveChats([row.chatId]);
    useChatStore.getState().patchRow(row.chatId, { status: next ? 'archived' : 'active' });
    void api.archiveChat(row.chatId, next).catch((err) => {
      // A 404 means the server holds no such chat: the row is a ghost drawn
      // from a stray event (e.g. a chat.error for an id that never existed).
      // Reverting would leave it stuck in the sidebar forever; drop it.
      if (err instanceof ApiError && err.status === 404) {
        useChatStore.getState().retractChat(row.chatId);
        return;
      }
      useChatStore.getState().patchRow(row.chatId, { status: next ? 'active' : 'archived' });
      useUiStore
        .getState()
        .pushError(errorCopy.failed('archive'), { detail: (err as Error).message });
    });
  }

  function handleArchive(e: ReactMouseEvent): void {
    // Don't navigate into the chat — this is a sidebar-only management action.
    e.preventDefault();
    e.stopPropagation();
    applyArchive();
  }

  // E4: the sidebar pin control toggles pinned state — optimistic flip + REST
  // POST (fires `chat.pin_request` host-side), reverting on failure. This is
  // the same wire path the chat-header kebab uses; the sidebar affordance was
  // previously a dead marker.
  function applyPin(): void {
    const was = row.pinned;
    useChatStore.getState().setPinned(row.chatId, !was);
    void api.pinChat(row.chatId, !was).catch((err) => {
      useChatStore.getState().setPinned(row.chatId, was);
      useUiStore.getState().pushError(errorCopy.failed('pin'), { detail: (err as Error).message });
    });
  }

  function handlePin(e: ReactMouseEvent): void {
    e.preventDefault();
    e.stopPropagation();
    applyPin();
  }

  // E5: restore a soft-deleted chat back to the active list.
  function applyRestore(): void {
    useChatStore.getState().patchRow(row.chatId, { status: 'active' });
    void api.restoreChat(row.chatId).catch((err) => {
      useChatStore.getState().patchRow(row.chatId, { status: 'deleted' });
      useUiStore
        .getState()
        .pushError(errorCopy.failed('restore'), { detail: (err as Error).message });
    });
  }

  function handleRestore(e: ReactMouseEvent): void {
    e.preventDefault();
    e.stopPropagation();
    applyRestore();
  }

  // spec/04 § Snooze: bring a snoozed chat back now. Optimistic clear + POST,
  // reverting on failure (NO FALLBACK) — same shape as archive/pin/restore.
  function applyUnsnooze(): void {
    const was = row.snoozedUntil;
    useChatStore.getState().patchRow(row.chatId, { snoozedUntil: null });
    void api.snoozeChat(row.chatId, null).catch((err) => {
      useChatStore.getState().patchRow(row.chatId, { snoozedUntil: was });
      useUiStore
        .getState()
        .pushError(errorCopy.failed('unsnooze'), { detail: (err as Error).message });
    });
  }

  function handleUnsnooze(e: ReactMouseEvent): void {
    e.preventDefault();
    e.stopPropagation();
    applyUnsnooze();
  }

  // spec/04 § Hidden: Unhide — move a hidden chat into the active list without
  // sending anything. Optimistic clear + POST, reverting on failure (NO
  // FALLBACK) — same shape as unsnooze.
  function applyShow(): void {
    useChatStore.getState().patchRow(row.chatId, { hidden: false });
    void api.hideChat(row.chatId, false).catch((err) => {
      useChatStore.getState().patchRow(row.chatId, { hidden: true });
      useUiStore.getState().pushError(errorCopy.failed('show'), { detail: (err as Error).message });
    });
  }

  function handleShow(e: ReactMouseEvent): void {
    e.preventDefault();
    e.stopPropagation();
    applyShow();
  }

  // Hide from the menu: optimistic set + POST, reverting on failure (NO
  // FALLBACK) — the mirror of applyShow.
  function applyHide(): void {
    useChatStore.getState().patchRow(row.chatId, { hidden: true });
    void api.hideChat(row.chatId, true).catch((err) => {
      useChatStore.getState().patchRow(row.chatId, { hidden: false });
      useUiStore.getState().pushError(errorCopy.failed('hide'), { detail: (err as Error).message });
    });
  }

  // Set / edit / clear the chat goal — the same REST mutation as `/goal` and the
  // chat header's "Set goal". The input is seeded with the current goal; empty
  // clears it. Optimistic, reverting + toasting on failure (NO FALLBACK).
  async function applySetGoal(): Promise<void> {
    const value = await useUiStore.getState().prompt({
      title: 'Set goal',
      initialValue: row.goal ?? '',
      confirmLabel: 'Set goal',
    });
    if (value === null) return;
    const next = value.trim() === '' ? null : value.trim();
    const previous = row.goal ?? null;
    if (next === previous) return;
    useChatStore.getState().setGoal(row.chatId, next);
    void api.setGoal(row.chatId, next).catch((err) => {
      useChatStore.getState().setGoal(row.chatId, previous);
      useUiStore
        .getState()
        .pushError(errorCopy.failed('set goal'), { detail: (err as Error).message });
    });
  }

  // spec/14 § Row context menu — the row's actions at the pointer. Deliberately
  // the actions that already exist on the row or in the chat header, so the
  // menu is a way of REACHING them on a chat you have not opened rather than a
  // second set of behaviours.
  function contextItems(): ContextMenuItem[] {
    // Right-clicking a row inside a multi-selection acts on the whole selection.
    const selection = useSelectionStore.getState().selected;
    if (selectable && selection.length > 1 && selection.includes(row.chatId)) {
      return bulkContextItems(selection);
    }
    if (deleted) {
      return [
        {
          id: 'restore',
          label: 'Restore',
          icon: <RotateCcw size={14} aria-hidden />,
          run: applyRestore,
        },
      ];
    }
    const items: ContextMenuItem[] = [];
    if (hidden) {
      items.push({
        id: 'show',
        label: 'Unhide',
        icon: <Eye size={14} aria-hidden />,
        run: applyShow,
      });
    }
    if (snoozed) {
      items.push({
        id: 'unsnooze',
        label: 'Unsnooze',
        icon: <Clock size={14} aria-hidden />,
        run: applyUnsnooze,
      });
    }
    items.push(
      ...openItems(ref, seq),
      {
        id: 'rename',
        label: 'Rename',
        icon: <Pencil size={14} aria-hidden />,
        run: () => void renameChat(row.chatId),
      },
      {
        id: 'duplicate',
        label: 'Duplicate chat',
        icon: <Copy size={14} aria-hidden />,
        run: () => void duplicateChat(row),
      },
      ...(row.lastSeq >= 0 && (row.lastMessageSeq ?? row.lastSeq) <= row.lastReadSeq
        ? [
            {
              id: 'mark-unread',
              label: 'Mark as unread',
              icon: <MailOpen size={14} aria-hidden />,
              run: () => useChatStore.getState().markUnread(row.chatId),
            },
          ]
        : []),
      ...(isAskOutstanding(row)
        ? [
            {
              id: 'ask-done',
              label: 'Action done',
              icon: <Check size={14} aria-hidden />,
              run: () => pressAskDone(row.chatId),
            },
            {
              id: 'ask-reject',
              label: 'Reject action',
              icon: <CloseIcon size={14} aria-hidden />,
              run: () => pressAskReject(row.chatId),
            },
          ]
        : []),
      {
        id: 'pin',
        label: row.pinned ? 'Unpin' : 'Pin',
        icon: <Pin size={14} aria-hidden />,
        run: applyPin,
      },
      {
        id: 'set-goal',
        label: row.goal ? 'Edit goal' : 'Set goal',
        icon: <Target size={14} aria-hidden />,
        run: () => void applySetGoal(),
      },
      ...(tasksOnNow() ? [moveToTaskItem(row.chatId)] : []),
      ...(snoozed
        ? []
        : [
            {
              id: 'snooze',
              label: 'Snooze',
              icon: <Clock size={14} aria-hidden />,
              run: () => undefined,
              submenu: [
                ...currentChoices()
                  .filter((c) => c.id !== 'until-done')
                  .map((c) => ({
                    id: `snooze-${c.id}`,
                    label: c.label,
                    icon: <Clock size={14} aria-hidden />,
                    run: () => {
                      const fresh = chosenNow(c.id);
                      if (fresh) {
                        snooze({
                          targets: [row],
                          until: fresh.until,
                          name: chatName(row),
                          scope: 'chat',
                        });
                      }
                    },
                  })),
                {
                  id: 'snooze-custom',
                  label: 'Pick a time…',
                  icon: <Clock size={14} aria-hidden />,
                  run: () =>
                    useUiStore.getState().openSnoozeSheet({ kind: 'chat', chatId: row.chatId }),
                },
              ],
            },
          ]),
      ...(snoozed
        ? []
        : [
            {
              id: 'snooze-until-done',
              label: 'Snooze until done',
              icon: <Clock size={14} aria-hidden />,
              run: () => snoozeUntilDone(row),
            },
          ]),
      ...(hidden
        ? []
        : [
            {
              id: 'hide',
              label: 'Hide',
              icon: <EyeOff size={14} aria-hidden />,
              run: applyHide,
            },
          ]),
      {
        id: 'archive',
        label: archived ? 'Unarchive' : 'Archive',
        icon: archived ? <PackageOpen size={14} aria-hidden /> : <Archive size={14} aria-hidden />,
        run: applyArchive,
      },
      {
        id: 'delete',
        label: 'Delete',
        icon: <DeleteIcon size={14} />,
        danger: true,
        run: () => void deleteChat(row),
      },
    );
    return items;
  }

  // Row click — plain vs shift (spec/14 § Sidebar → Selecting multiple rows).
  // A plain click opens the chat AND becomes the selection anchor, clearing any
  // selection. A shift-click never opens: it range-selects from the anchor.
  // ⌘/Ctrl-click opens a window and leaves the selection alone.
  function handleRowClick(e: ReactMouseEvent): void {
    const modified = e.metaKey || e.ctrlKey;
    if (e.shiftKey && !modified) {
      e.preventDefault();
      if (selectable) useSelectionStore.getState().extendTo(row.chatId);
      return;
    }
    if (!modified) {
      if (selectable) useSelectionStore.getState().anchorAt(row.chatId);
      else useSelectionStore.getState().clear();
    }
    clicks.onClick(e);
    if (!modified) onOpened?.();
  }

  // spec/14 § Copy: the row name ellipsises at rest and clips harder still while
  // hovered (the row tools take the slot), so the full title is always carried
  // as the row's tooltip. That is a VALUE, not an explanation, and it is the
  // only tooltip a row gets.
  const manualSort = useUiStore((s) => s.chatSort === 'manual');
  const reorderable =
    (manualSort || pinned) && !special && !archived && !deleted && !snoozed && !hidden;
  const [dropOver, setDropOver] = useState(false);
  // A manually sorted or pinned row takes drops from its siblings.
  // A file dragged from the desktop onto a row attaches to that chat's draft
  // without opening it (same upload path as the composer's own drop).
  const fileDroppable = !special && !deleted;
  const tabDrag = refDragSource(ref);
  const dragProps = {
    draggable: true,
    onDragStart: (e: DragEvent) => {
      e.dataTransfer.setData('application/x-patch-chat', row.chatId);
      tabDrag.onDragStart(e);
    },
    onDragOver: (e: DragEvent) => {
      if (fileDroppable && Array.from(e.dataTransfer.types).includes('Files')) {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        setDropOver(true);
        return;
      }
      if (!reorderable || !e.dataTransfer.types.includes('application/x-patch-chat')) return;
      e.preventDefault();
      setDropOver(true);
    },
    onDragLeave: () => setDropOver(false),
    onDrop: (e: DragEvent) => {
      if (fileDroppable && Array.from(e.dataTransfer.types).includes('Files')) {
        e.preventDefault();
        setDropOver(false);
        void filesFromDataTransfer(e.dataTransfer).then((files) => {
          if (files.length === 0) return;
          useComposerAttachmentStore
            .getState()
            .attach(row.chatId, { kind: 'chat', chatId: row.chatId }, files);
        });
        return;
      }
      if (!reorderable) return;
      e.preventDefault();
      setDropOver(false);
      const dragId = e.dataTransfer.getData('application/x-patch-chat');
      if (dragId === '' || dragId === row.chatId) return;
      const section = (e.currentTarget as HTMLElement).closest('.sb-folder');
      if (section === null) throw new Error('manual reorder: row is outside a project section');
      const siblings = Array.from(section.querySelectorAll('[data-testid^="chat-row-"]')).map(
        (el) => (el.getAttribute('data-testid') as string).slice('chat-row-'.length),
      );
      if (!siblings.includes(dragId)) return; // dragged in from another project
      useUiStore.getState().moveChatManual(siblings, dragId, row.chatId);
    },
  };
  return (
    <>
      <a
        href={hrefOf(ref, seq)}
        className={dropOver ? `${cls} drop-target` : cls}
        data-testid={`chat-row-${row.chatId}`}
        {...dragProps}
        onClick={handleRowClick}
        onAuxClick={clicks.onAuxClick}
        {...(selectable ? { 'aria-selected': isSelected } : {})}
        {...(special
          ? {}
          : {
              onContextMenu: (e: ReactMouseEvent) => {
                // A right-click outside the selection is about that row alone.
                if (!isSelected) useSelectionStore.getState().clear();
                menu.openAt(e);
              },
            })}
        title={title}
      >
        {special ? (
          <Compass className="manager-glyph" data-testid="manager-glyph" size={16} aria-hidden />
        ) : badge === 'signin' ? (
          // Waiting for sign-in carries its Sign in action on the row too
          // (spec/05 § Chat status): the badge itself goes to the sign-in,
          // so the row keeps its three-column shape.
          <Link
            to={CONNECT_PATH}
            className="row-signin"
            data-testid={`row-signin-${row.chatId}`}
            aria-label="Sign in"
            title="Sign in"
            onClick={(e) => e.stopPropagation()}
          >
            <StatusBadge badge={badge} pendingWake={null} failureReason={null} />
          </Link>
        ) : (
          <StatusBadge
            badge={badge}
            pendingWake={row.pendingWake}
            failureReason={row.chatStatus?.message ?? null}
            statusKind={serverLabel?.kind ?? null}
          />
        )}
        {/* spec/04 § Goals, spec/14 § Sidebar § Row marks — the goal marker is
          the ONLY mark that sits beside the title. The status column already
          says what the turn is doing, and the pin is read from the top-right
          slot (`.when-pin`), so a row never stacks more than one glyph before
          its name. The marker renders INSIDE `.name`'s own cell: the row is a
          3-column grid (badge · name · top-right slot) with no column for an
          extra sibling, so a sibling marker gets auto-placed into the name's
          cell and shoves `.name` into an implicit next row. Only a goal row
          takes the nested shape — an ordinary row keeps the plain text node. */}
        {row.goal !== null || goalMet ? (
          <span className="name has-marks">
            <span className="name-text">{title}</span>
            <span
              className={goalMet ? 'goal-marker is-met' : 'goal-marker'}
              data-testid={`goal-marker-${row.chatId}`}
              data-goal-state={goalMet ? 'met' : 'working'}
              title={goalMet ? `Goal met: ${row.lastGoal?.condition}` : `Goal: ${row.goal}`}
            >
              <Target size={12} aria-label={goalMet ? 'goal met' : 'working toward a goal'} />
            </span>
          </span>
        ) : (
          <span className="name">{title}</span>
        )}
        {project ? (
          <span className="preview" data-testid={`row-project-${row.chatId}`}>
            {project}
          </span>
        ) : null}
        {statusLabel ? (
          <span
            className={`preview status-label is-${statusLabel.kind}`}
            data-testid={`row-status-${row.chatId}`}
          >
            {statusLabel.text}
          </span>
        ) : preview ? (
          <span className="preview" data-testid={`row-preview-${row.chatId}`}>
            {preview}
          </span>
        ) : null}
        {matchLine ?? null}
        {back?.line ? (
          <span
            className={`snooze-back-line is-${back.line.tone}`}
            data-testid={`snooze-back-line-${row.chatId}`}
          >
            {back.line.text}
          </span>
        ) : null}
        {stateLine ? (
          <span className="snooze-back-line" data-testid={`snooze-state-${row.chatId}`}>
            <Clock size={12} aria-hidden />
            {stateLine}
          </span>
        ) : null}
        {hostLabel && !special ? (
          <span className="preview" data-testid={`row-host-${row.chatId}`}>
            {hostLabel}
          </span>
        ) : null}
        {/* Deleted rows show a Restore action; every other non-special row shows
          the relative time that swaps to an archive button on hover
          (spec/14 ## Chat lifecycle → Manual archive). */}
        {snoozed ? (
          <span className="row-when" data-testid={`row-when-${row.chatId}`}>
            <span className="when-time mono" data-testid={`snooze-when-${row.chatId}`}>
              {row.snoozedUntil === null
                ? ''
                : `${isSnoozeUntilComplete(row.snoozedUntil) ? 'until ' : ''}${formatWakeAt(row.snoozedUntil)}`}
            </span>
            <button
              type="button"
              className="restore-btn"
              data-testid={`unsnooze-btn-${row.chatId}`}
              onClick={handleUnsnooze}
              title="Unsnooze"
              aria-label="Unsnooze chat"
            >
              <Clock size={14} aria-hidden />
            </button>
          </span>
        ) : hidden ? (
          <span className="row-when" data-testid={`row-when-${row.chatId}`}>
            <span className="when-time mono">{formatWhen(row.lastUpdated)}</span>
            <button
              type="button"
              className="restore-btn"
              data-testid={`show-btn-${row.chatId}`}
              onClick={handleShow}
              title="Unhide"
              aria-label="Unhide chat"
            >
              <Eye size={14} aria-hidden />
            </button>
          </span>
        ) : deleted ? (
          <span className="row-when" data-testid={`row-when-${row.chatId}`}>
            <span className="when-time mono">{formatWhen(row.lastUpdated)}</span>
            <button
              type="button"
              className="restore-btn"
              data-testid={`restore-btn-${row.chatId}`}
              onClick={handleRestore}
              title="Restore"
              aria-label="Restore chat"
            >
              <RotateCcw size={14} aria-hidden />
            </button>
          </span>
        ) : !special ? (
          <span className="row-when" data-testid={`row-when-${row.chatId}`}>
            {/* spec/14 § Sidebar §3 — a pinned row marks its state at rest
              with a small grey pin beside the time, in the slot the pin BUTTON
              takes over on hover, so the state is read in the same place it
              is changed. Beside the time rather than the title: the title
              line carries at most one mark (the goal marker), and a pin
              stacked in front of it next to the status badge was the third
              glyph in a line on a pinned goal row. */}
            {row.pinned ? (
              <Pin
                className="when-pin"
                data-testid={`row-pin-${row.chatId}`}
                size={11}
                aria-label="pinned"
              />
            ) : null}
            <span className="when-time mono">
              {archived ? formatArchivedAt(row.lastUpdated) : formatWhen(row.lastUpdated)}
            </span>
          </span>
        ) : null}
        {deleted || snoozed || hidden ? null : (
          <span className="row-tools">
            {/* Archive (spec/14 ## Chat lifecycle → Manual archive). Grouped with
            the other row actions top-right; special threads can't be archived. */}
            {special ? null : (
              <button
                type="button"
                className="pin-btn archive-btn"
                data-testid={`archive-btn-${row.chatId}`}
                onClick={handleArchive}
                title={archived ? 'Unarchive' : 'Archive'}
                aria-label={archived ? 'Unarchive chat' : 'Archive chat'}
              >
                {archived ? (
                  <PackageOpen size={14} aria-hidden />
                ) : (
                  <Archive size={14} aria-hidden />
                )}
              </button>
            )}
            {/* E4: pin/unpin toggle. Special threads have fixed slots and can't be
            pinned (spec/04 § Pinning), so the control is hidden for them. */}
            {special ? null : (
              <button
                type="button"
                className={`pin-btn ${row.pinned ? 'is-pinned' : ''}`}
                data-testid={`pin-btn-${row.chatId}`}
                onClick={handlePin}
                title={row.pinned ? 'Unpin' : 'Pin'}
                aria-label={row.pinned ? 'Unpin chat' : 'Pin chat'}
                aria-pressed={row.pinned}
              >
                <Pin size={14} aria-hidden />
              </button>
            )}
            {/* spec/06 ## Voice-note shortcuts on every chat row: press-and-hold
            the mic to open the voice-note overlay targeted at THIS row's chat
            (without opening it); release sends. A bare click must not navigate
            into the chat. */}
            <button
              type="button"
              // On the Manager row this sits in a trio with Call and Hands-free
              // (spec/14 § Manager) — same accent-tinted, always-visible size as
              // those two, rather than the small grey hover-tool ordinary rows use.
              className={`mic-btn${special ? ' mic-btn--manager-ctl' : ''}`}
              title="Voice note"
              aria-label="voice note"
              data-testid={`row-mic-${row.chatId}`}
              onMouseDown={(e) => {
                // Left button only: a right-click on the mic is a request for the
                // row's context menu, and starting a recording from it would be a
                // hidden side effect of opening a menu.
                if (e.button !== 0) return;
                e.preventDefault();
                e.stopPropagation();
                const note = useVoiceStore.getState().note;
                // Second tap while already in a sustained toggle session → send.
                if (note && note.chatId === row.chatId && note.gesture === 'toggle') {
                  sendVoiceNote();
                  pressAt.current = null;
                  return;
                }
                pressAt.current = Date.now();
                void startVoiceNote(row.chatId, 'ptt');
              }}
              onMouseUp={(e) => {
                e.preventDefault();
                e.stopPropagation();
                const started = pressAt.current;
                pressAt.current = null;
                if (started === null) return; // release of the send-tap above
                const note = useVoiceStore.getState().note;
                if (!note || note.gesture !== 'ptt') return;
                if (Date.now() - started < TAP_MS) {
                  // Tap, not hold → enter persistent Superwhisper-style toggle mode.
                  promoteNoteToToggle();
                } else {
                  sendVoiceNote();
                }
              }}
              onMouseLeave={() => {
                // Pointer left while holding: commit the PTT note (it was a hold,
                // not a tap). A toggle session is unaffected — it persists.
                const started = pressAt.current;
                if (started === null) return;
                pressAt.current = null;
                const note = useVoiceStore.getState().note;
                if (note && note.gesture === 'ptt' && Date.now() - started >= TAP_MS) {
                  sendVoiceNote();
                } else if (note && note.gesture === 'ptt') {
                  // Left before the tap threshold elapsed — treat as a tap.
                  promoteNoteToToggle();
                }
              }}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
            >
              <Mic size={14} aria-hidden />
            </button>
            {/* Call — a live voice call with the Manager (spec/07 § Session modes,
              mode 'call'). Same control, icon and behaviour as the composer's own
              Call button (Composer.tsx `call-btn`, spec/14 § Composer): it opens
              the session; ending it is the open session's own control (VoiceBar),
              not a toggle here. Manager-only — ordinary rows reach calls by
              opening the chat. */}
            {special ? (
              <button
                type="button"
                className="mic-btn mic-btn--manager-ctl"
                title="Call"
                aria-label="call"
                data-testid="row-call"
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  void startCall(row.chatId);
                }}
              >
                <Phone size={14} aria-hidden />
              </button>
            ) : null}
            {/* Hands-free — the same sustained session as Call, opened in
              continuous mode (spec/07 § Session modes, mode 'hands-free'). It sits
              open for hours while the user is plastering a wall or driving, and
              only speaks when the Manager decides something is worth the
              interruption. Clicking it while one is open ends it, so a single
              control both starts and stops. */}
            {special ? (
              <button
                type="button"
                className={`mic-btn mic-btn--manager-ctl${handsFreeOpen ? ' active' : ''}`}
                title={handsFreeOpen ? 'End hands-free session' : 'Hands-free'}
                aria-label={handsFreeOpen ? 'end hands-free session' : 'start hands-free session'}
                data-testid="row-handsfree"
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  if (handsFreeOpen) {
                    endVoiceCall();
                    return;
                  }
                  void startVoiceCall(row.chatId, 'hands-free');
                }}
              >
                <Ear size={14} aria-hidden />
              </button>
            ) : null}
          </span>
        )}
      </a>
      {/* spec/14 § Row context menu. Portalled to the body, so it is drawn
          outside the row's clipped, scrolling ancestors — and rendered as the
          row's SIBLING, not its child: a portal still bubbles its events
          through the REACT tree, so a menu item inside the <a> would reach
          the row's own click handler and navigate into the chat. Special
          threads get no menu at all — none of its actions applies to them, so
          the browser keeps its own. */}
      {special ? null : (
        <ContextMenu
          anchor={menu.anchor}
          items={menu.anchor === null ? [] : contextItems()}
          onClose={menu.close}
          label="Chat actions"
          testId={`chat-context-menu-${row.chatId}`}
        />
      )}
    </>
  );
});

/** Compact relative time for sidebar rows (e.g. `2m`, `3h`, `5d`). */
// An archived row's `lastUpdated` is frozen at archive time, so a bare "3d"
// would read as the chat's age. Say what it is, with the absolute time.
function formatArchivedAt(ms: number): string {
  if (!ms) return '';
  return `Archived ${formatDateTime(ms)}`;
}

function formatWhen(ms: number): string {
  if (!ms) return '';
  const delta = Date.now() - ms;
  if (delta < 60_000) return 'now';
  const mins = Math.floor(delta / 60_000);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}
