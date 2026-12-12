// ChatHeader — three zones on one centre-line (spec/14 § Chat panel header):
// Back / Forward (far left), generated chat name + waiting pill + Open in new
// window (centre, folder · host in the title's tooltip), and the action icons (far
// right): Editor (merged Files/Open editor), Archive, then a ⋯ overflow menu
// holding Tools, Snooze, Move to… and Delete.
//
// Archive is the one reversible action left as a direct icon; Move and the
// destructive Delete sit behind the menu, same reasoning as before — the icon
// reached for by habit is the one that can be undone without a menu in the way.
//
// The action row also carries a SECOND rendering of the same actions, a
// hamburger dropdown (`.head-hamburger`), which `index.css`'s `@container`
// rule on `.chat-head-actions` swaps in for the icon rail once the row's own
// width can't fit every icon cleanly (App Updates: icons should collapse
// into a menu rather than scroll/shrink). Both renderings call the exact same
// handlers defined below — no logic is duplicated, only the JSX shape.

import { ReachSwitch } from './ReachSwitch.js';
import { useExperimental } from '../stores/preferencesStore.js';
import { useEffect, useRef, useState, type JSX } from 'react';
import { usePresenceStore } from '../stores/presenceStore.js';
import { useChatStore } from '../stores/chatStore.js';
import { clearComposerDraft } from '../stores/composerDraftStore.js';
import { api } from '../api/rest.js';
import { useUiStore } from '../stores/uiStore.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import type { ChatRow } from '../stores/types.js';
import { SPECIAL_THREAD_IDS, compactModelLabel, headerPill, errorCopy } from '@patch/wire';
import { isHidden } from '../stores/types.js';
import {
  Edit3,
  Archive,
  EyeOff,
  PackageOpen,
  MoreHorizontal,
  Menu,
  ExternalLink,
  Wrench,
  GitFork,
  Power,
  ArrowRightLeft,
  Eraser,
  ListPlus,
  Target,
  Copy,
  Folder,
  Globe,
  SquareTerminal,
  X,
  Volume2,
  Clock,
  Settings,
  CircleAlert,
  Plus,
} from 'lucide-react';
import { StatusBadge } from './StatusBadge.js';
import { useChatBadge } from './ChatStatusBadge.js';
import { groupColourClass, useNewTabItems } from './PaneArea.js';
import { ContextMenu, useContextMenu, type ContextMenuAnchor } from './ContextMenu.js';
import { usePadsStore } from '../stores/padsStore.js';
import { findTabByKey, tabKey, type TabDescriptor } from '../stores/layoutStore.js';
import { useSideThreadsStore } from '../stores/sideThreadsStore.js';
import { useLocation, useNavigate } from 'react-router-dom';
import { DeleteIcon, YinYangIcon } from './icons.js';
import { NavHistoryControls } from './NavHistoryControls.js';
import { deriveChatTitle } from '../lib/chatTitle.js';
import { folderLabel } from '../lib/folderLabel.js';
import { navigateAfterArchive } from '../lib/archiveNav.js';
import { openChatInNewWindow } from '../lib/newWindow.js';
import { SnoozeMenu } from './SnoozeMenu.js';
import { applySnooze } from '../lib/snoozeApply.js';
import { UNTIL_COMPLETE_PRESET } from '../lib/snoozePresets.js';
import { stripMarkdown } from '../lib/stripMarkdown.js';
import { MoveChatModal } from './MoveChatModal.js';
import { GoalEditor, planOf, type GoalDraft } from './GoalEditor.js';
import { WakeEditModal } from './WakeEditModal.js';
import { useDismissOnClickOff } from '../lib/dismissOnClickOff.js';
import { shortcutTitle, useActionGlyphs } from '../lib/shortcuts.js';
import { useReadAloud } from '../lib/readAloud.js';
import { isPlainEnter } from '../lib/submitChord.js';

// The Manager occupies a fixed slot and cannot be pinned or
// deleted; their crumb is suppressed (crumb == name would duplicate the word).
const SPECIAL_THREAD_ID_SET: ReadonlySet<string> = new Set(Object.values(SPECIAL_THREAD_IDS));

function specialThreadLabel(chatId: string): string | null {
  if (chatId === SPECIAL_THREAD_IDS.manager) return 'Manager';
  return null;
}

const ICON = 18;

/** Set when the header is a group's header (spec/14 § Groups): it then also
 *  carries the status badge, the group's number while several groups are on
 *  screen, the tool buttons and the group's close button. */
export interface GroupHeaderProps {
  groupId: string;
  index: number;
  numbered: boolean;
  onClose: (() => void) | null;
}

function GroupBadge({ row }: { row: ChatRow }): JSX.Element | null {
  const badge = useChatBadge(row);
  if (!badge) return null;
  return (
    <StatusBadge
      badge={badge}
      pendingWake={row.pendingWake ?? null}
      failureReason={row.chatStatus?.message ?? null}
    />
  );
}

/** Files, Browser, Editor and Terminal: each toggles that tab in the group's
 *  focused pane, the same action as any other tab. Labels collapse to icons
 *  when the group is narrow (`.group-card` is the query container). */
function GroupTools({ chatId, groupId }: { chatId: string; groupId: string }): JSX.Element | null {
  const filesOn = useExperimental('experimentalFiles');
  const editorOn = useExperimental('experimentalEditor');
  const terminalOn = useExperimental('experimentalTerminal');
  const toggleTab = useLayoutStore((s) => s.toggleTab);
  const editorGlyphs = useActionGlyphs('toggleEditor');
  const terminalGlyphs = useActionGlyphs('toggleTerminal');
  const chords: Record<string, string> = { editor: editorGlyphs, terminal: terminalGlyphs };
  const root = useLayoutStore((s) => s.groups.find((g) => g.id === groupId)?.root ?? null);
  const items: { id: string; label: string; icon: JSX.Element; descriptor: TabDescriptor }[] = [
    {
      id: 'files',
      label: 'Files',
      icon: <Folder size={16} aria-hidden />,
      descriptor: { kind: 'page', page: 'files', chatId },
    },
    {
      id: 'browser',
      label: 'Browser',
      icon: <Globe size={16} aria-hidden />,
      descriptor: { kind: 'browser', chatId },
    },
    {
      id: 'editor',
      label: 'Editor',
      icon: <Edit3 size={16} aria-hidden />,
      descriptor: { kind: 'page', page: 'files', chatId },
    },
    {
      id: 'terminal',
      label: 'Terminal',
      icon: <SquareTerminal size={16} aria-hidden />,
      descriptor: { kind: 'terminal', chatId },
    },
  ];
  const shown = items.filter(
    (it) =>
      (it.id === 'files' && filesOn) ||
      (it.id === 'editor' && editorOn) ||
      (it.id === 'terminal' && terminalOn) ||
      // Browser rides along with the tool strip: it appears once any tool does.
      (it.id === 'browser' && (filesOn || editorOn || terminalOn)),
  );
  if (shown.length === 0) return null;
  return (
    <div className="group-tools" data-testid="group-tools">
      {shown.map((it) => {
        const open = root !== null && findTabByKey(root, tabKey(it.descriptor)) !== null;
        return (
          <button
            key={it.id}
            type="button"
            className={`group-tool${open ? ' on' : ''}`}
            data-testid={`group-tool-${it.id}`}
            aria-label={it.label}
            aria-pressed={open}
            title={chords[it.id] ? shortcutTitle(it.label, chords[it.id]!) : it.label}
            onClick={() => toggleTab(it.descriptor)}
          >
            {it.icon}
            <span className="group-tool-label">{it.label}</span>
          </button>
        );
      })}
    </div>
  );
}

/** The group's new-tab menu (Browser, artifacts, Pads, other chats, pages). It
 *  lives in the header because a pane holding only its chat draws no tab row,
 *  and so no "+". */
function GroupNewTabMenu({
  groupId,
  anchor,
  onClose,
}: {
  groupId: string;
  anchor: ContextMenuAnchor | null;
  onClose: () => void;
}): JSX.Element | null {
  const group = useLayoutStore((s) => s.groups.find((g) => g.id === groupId));
  const items = useNewTabItems(group ?? null, anchor !== null);
  if (!group) return null;
  return (
    <ContextMenu
      anchor={anchor}
      items={items}
      onClose={onClose}
      label="New tab"
      testId={`tab-new-menu-${groupId}`}
      searchPlaceholder="Open…"
    />
  );
}

export function ChatHeader({
  row,
  group,
}: {
  row: ChatRow;
  group?: GroupHeaderProps;
}): JSX.Element {
  const filesOn = useExperimental('experimentalFiles');
  const editorOn = useExperimental('experimentalEditor');
  const terminalOn = useExperimental('experimentalTerminal');
  const pill = headerPill(row.chatStatus);
  const archiveGlyphs = useActionGlyphs('archiveCurrent');
  const zenGlyphs = useActionGlyphs('toggleZen');
  const editorGlyphs = useActionGlyphs('toggleEditor');
  const patchRow = useChatStore((s) => s.patchRow);
  const setGoal = useChatStore((s) => s.setGoal);
  const [goalOpen, setGoalOpen] = useState(false);
  const pushError = useUiStore((s) => s.pushError);
  const zen = useUiStore((s) => s.zenMode);
  const setZenMode = useUiStore((s) => s.setZenMode);
  const setToolsPanelChatId = useUiStore((s) => s.setToolsPanelChatId);
  const setTaskAddChatId = useUiStore((s) => s.setTaskAddChatId);
  const navigate = useNavigate();
  const location = useLocation();
  const newTabMenu = useContextMenu();
  const openNewTab = (e: React.MouseEvent): void => {
    void usePadsStore.getState().refresh();
    newTabMenu.openAt(e);
  };
  // spec/14 § Side threads panel — "A Threads icon in the chat header opens
  // the panel with all this chat's side threads." Shown only once the chat
  // actually has one (an empty panel with nothing to pick from is a dead end).
  const branchGraph = useChatStore((s) => s.branchGraphs[row.chatId]);
  const sideThreadBranches = (branchGraph?.branches ?? []).filter((b) => b.sideThread);
  const openThread = useSideThreadsStore((s) => s.openThread);
  const threadsActiveTab = useSideThreadsStore((s) => s.activeTabByChatId[row.chatId]);

  const isSpecial = SPECIAL_THREAD_ID_SET.has(row.chatId);
  // The Manager is never switched off from here: its chat always works, and
  // Auto manager (ManagerBar) is what turns its automatic work off.
  const canDisable = row.chatId !== SPECIAL_THREAD_IDS.manager;
  // For a special thread the label is authoritative and shown once as the title.
  // Otherwise spec/04 § Name: the AI-generated title; until it lands, the folder
  // basename, then "New chat" — never the raw first message or ULID.
  const title = specialThreadLabel(row.chatId) ?? deriveChatTitle(row.name);
  // The host this chat is pinned to, by its user-editable name. Falls back
  // to the raw hostId only while that host has yet to report a name —
  // shown rather than hidden, because "which host is this running on" has no
  // safe default answer. An optimistically-seeded row has neither yet
  // (chatStore's `emptyRow` uses `hostId: ''`), and there is nothing to draw.
  const hostReport = usePresenceStore((s) => s.hosts[row.hostId]?.host ?? null);
  const hostLabel = (hostReport?.hostName ?? row.hostId).trim();
  // spec/14 § Chat panel header — rename in place. `draft` non-null means the
  // title is currently a text field. It is seeded from the stored `row.name`,
  // NOT the displayed title: the derived folder label is a display fallback and
  // committing it would silently promote a folder basename into a real name.
  const [draft, setDraft] = useState<string | null>(null);
  const editing = draft !== null;
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (editing) inputRef.current?.select();
  }, [editing]);

  // The ⋯ overflow menu (spec/14 § Chat panel header). Same dismissal contract
  // as every other anchored pop-up: click-off and Esc.
  const [menuOpen, setMenuOpen] = useState(false);
  const [wakeOpen, setWakeOpen] = useState(false);
  // spec/04 § Moving a chat to another host — the Move dialog.
  const [moveOpen, setMoveOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const menuTriggerRef = useRef<HTMLButtonElement | null>(null);
  useDismissOnClickOff(menuOpen, [menuRef, menuTriggerRef], () => setMenuOpen(false));
  useEffect(() => {
    if (!menuOpen) return;
    function onKey(e: KeyboardEvent): void {
      if (e.key === 'Escape') setMenuOpen(false);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [menuOpen]);

  // Copy the chat ID so it can be quoted in bug reports. NO FALLBACK: a
  // rejected clipboard write toasts the error.
  function copyChatId(): void {
    setMenuOpen(false);
    navigator.clipboard.writeText(row.chatId).catch((err: unknown) => {
      pushError(errorCopy.failed('copy'), { detail: (err as Error).message });
    });
  }

  // The hamburger dropdown that replaces the whole icon rail at narrow widths
  // (see the file-header comment). Same anchored-pop-up dismissal contract as
  // every other menu here: click-off and Esc.
  const [hamburgerOpen, setHamburgerOpen] = useState(false);
  const hamburgerMenuRef = useRef<HTMLDivElement | null>(null);
  const hamburgerTriggerRef = useRef<HTMLButtonElement | null>(null);
  useDismissOnClickOff(hamburgerOpen, [hamburgerMenuRef, hamburgerTriggerRef], () =>
    setHamburgerOpen(false),
  );
  useEffect(() => {
    if (!hamburgerOpen) return;
    function onKey(e: KeyboardEvent): void {
      if (e.key === 'Escape') setHamburgerOpen(false);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [hamburgerOpen]);

  const archived = row.status === 'archived';
  // With no task list there is no task bar; this is where one is started.
  const canAddTasks = row.todos.length === 0;
  function addTasks(): void {
    setMenuOpen(false);
    setHamburgerOpen(false);
    setTaskAddChatId(row.chatId);
  }

  function commitRename(): void {
    if (draft === null) return;
    const next = draft.trim() === '' ? null : draft.trim();
    setDraft(null);
    if (next === row.name) return;
    const previous = row.name;
    patchRow(row.chatId, { name: next });
    void api.renameChat(row.chatId, next).catch((err: Error) => {
      patchRow(row.chatId, { name: previous });
      pushError(errorCopy.failed('rename'), { detail: err.message });
    });
  }

  // Editor (spec/14 § Chat panel header): opens this chat's Files tab, or
  // focuses it if already open — a second click while it's the focused tab
  // closes it instead (`toggleTab`), the same action the tab bar's own ×
  // takes. A tool-call click in the stream / `⌘'` still reach a file's diff
  // directly, as their own file tab — this button is just the general entry
  // point into the tree.
  function toggleEditor(): void {
    useLayoutStore.getState().toggleTab({ kind: 'page', page: 'files', chatId: row.chatId });
  }

  // Set / change / clear the chat goal from the menu — the same REST mutation
  // as `/goal`, optimistic, reverting + toasting on failure (NO FALLBACK). An
  // empty entry clears the goal. Unlike `/goal` it starts no turn.
  function promptGoal(): void {
    setGoalOpen(true);
  }
  function saveGoal(d: GoalDraft, thenSnooze = false): void {
    const previous = row.goal ?? null;
    const previousPlan = planOf(row);
    setGoal(row.chatId, d.goal, d.plan);
    const send =
      Object.keys(d.plan).length === 0
        ? api.setGoal(row.chatId, d.goal)
        : api.setGoal(row.chatId, d.goal, d.plan);
    // Snooze only once the host has the goal: "until complete" needs a goal to wait for.
    void send
      .then(() => {
        if (thenSnooze) {
          applySnooze({
            targets: [row],
            until: UNTIL_COMPLETE_PRESET.resolve(),
            name: stripMarkdown(deriveChatTitle(row.name ?? null)),
            isProject: false,
            navigate,
          });
        }
      })
      .catch((err) => {
        setGoal(row.chatId, previous, previousPlan);
        pushError(errorCopy.failed('set goal'), { detail: (err as Error).message });
      });
  }

  // Archive / unarchive (spec/04 § Lifecycle) — the header's default way to
  // clear a finished chat off the active list. Optimistic flip, reverted with a
  // toast on failure (NO FALLBACK), exactly like pin. Archiving also moves you
  // on to the next chat in the list; the destination is resolved before the
  // flip, while this chat is still in it.
  async function toggleArchive(): Promise<void> {
    const next = !archived;
    if (next) navigateAfterArchive(navigate, [row.chatId]);
    patchRow(row.chatId, { status: next ? 'archived' : 'active' });
    try {
      await api.archiveChat(row.chatId, next);
    } catch (err) {
      patchRow(row.chatId, { status: next ? 'active' : 'archived' });
      pushError(errorCopy.failed('archive'), { detail: (err as Error).message });
    }
  }

  // Hide (spec/04 § Hidden) — move a running chat out of the list. The chat
  // keeps running and the host tells the agent it is now in hidden mode.
  // Optimistic flip, reverting + toasting on failure (NO FALLBACK). Like
  // archive, hiding moves you on to the next chat, resolved before the flip.
  async function hide(): Promise<void> {
    navigateAfterArchive(navigate, [row.chatId]);
    patchRow(row.chatId, { hidden: true });
    try {
      await api.hideChat(row.chatId, true);
    } catch (err) {
      patchRow(row.chatId, { hidden: false });
      pushError(errorCopy.failed('hide'), { detail: (err as Error).message });
    }
  }
  const canHide = !isSpecial && row.status === 'active' && !isHidden(row);

  // Disable / enable (spec/06 § Disabled) — the special-thread "off" switch,
  // since `toggleArchive` above is refused for them server-side. Same
  // optimistic-flip-with-revert shape as archive/pin, minus the navigate-away:
  // a disabled special thread stays right where it is, just greyed out.
  async function toggleDisabled(): Promise<void> {
    const next = !row.disabled;
    patchRow(row.chatId, { disabled: next });
    try {
      await api.disableChat(row.chatId, next);
    } catch (err) {
      patchRow(row.chatId, { disabled: !next });
      pushError(errorCopy.failed('update'), { detail: (err as Error).message });
    }
  }

  // Manual session rotation (spec/06 § Session rotation) — the on-demand
  // version of what ThreadRotator does overnight: retire the underlying
  // Claude session and start fresh, seeded with a handoff digest. Only
  // special threads accumulate the kind of ever-growing context this exists
  // to clear; an ordinary chat's equivalent is starting a new chat. No
  // optimistic flip (there's no boolean to show) — the host posts its own
  // "Session rotated" system message into the transcript once it happens, and
  // a refusal (mid-turn, digest failure) is logged server-side rather than
  // answered here (same NO FALLBACK contract as the scheduled rotation).
  async function clearContext(): Promise<void> {
    try {
      await api.rotateChat(row.chatId);
    } catch (err) {
      pushError(errorCopy.failed('clear context'), { detail: (err as Error).message });
    }
  }

  async function handleDelete(): Promise<void> {
    // Recoverable soft-delete (spec/04 § Lifecycle) — the chat moves to the
    // sidebar's Deleted section and can be restored. Custom modal, not native.
    setMenuOpen(false);
    const ok = await useUiStore.getState().confirm({
      title: 'Delete chat',
      message: `Delete chat "${title}"? It moves to Deleted and can be restored from the sidebar.`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    // Optimistically flip to deleted; revert on failure (NO FALLBACK).
    patchRow(row.chatId, { status: 'deleted' });
    try {
      await api.deleteChat(row.chatId);
      // Deleted for real — its unsent composer text goes with it (spec/14
      // § Composer). After the call, so a failed delete keeps what was typed.
      clearComposerDraft(row.chatId);
    } catch (err) {
      patchRow(row.chatId, { status: 'active' });
      pushError(errorCopy.failed('delete'), { detail: (err as Error).message });
    }
  }

  // Folder and host live in the title's hover tooltip (spec/14 § Chat panel
  // header), not on screen: the message already names them and a second line
  // cost the bar its height. Each part is included only where genuinely known,
  // so an optimistic row (no host, no folder) gets no tooltip rather than a
  // lone dot. The model the chat runs on is the last part. Special threads have
  // no folder or machine — their label is the whole story.
  const modelHover = (row.model ? compactModelLabel(row.model) : '') || null;
  const titleHover =
    [
      isSpecial ? null : folderLabel(row.folder),
      !isSpecial && hostLabel !== '' ? hostLabel : null,
      modelHover,
    ]
      .filter((p): p is string => p !== null)
      .join(' · ') || undefined;

  const readAll = useReadAloud((st) => st.readAll);
  const setReadAll = useReadAloud((st) => st.setReadAll);

  return (
    <>
      <header className={`chat-head${group ? ' chat-head-group' : ''}`} data-testid="chat-head">
        {/* Far left: Back / Forward alone. Its own zone (spec/14 § Chat panel
          header) rather than a fourth flex child, because it is the zone that
          carries the flex share holding `.chat-head-title` on centre; a
          control outside it would push the title off centre by its own
          half-width. The folder/host crumb used to share this zone — it now
          sits under the title instead (below), so this zone is nav-only. */}
        <div className="chat-head-left">
          <NavHistoryControls />
        </div>

        {/* Centre: chat name (+ waiting pill) + Open in new window. Clicking the name renames in
          place (spec/14 § Chat panel header); a special thread's name is
          fixed. The title's tooltip is the folder · host line. */}
        <div className="chat-head-title">
          <div className="chat-head-title-row">
            {group ? <GroupBadge row={row} /> : null}
            {group?.numbered ? (
              <span
                className={`group-num ${groupColourClass(group.index)}`}
                data-testid="group-num"
              >
                {group.index + 1}
              </span>
            ) : null}
            {editing ? (
              <input
                ref={inputRef}
                className="chat-title display chat-title-input"
                data-testid="chat-title-input"
                aria-label="Chat name"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onBlur={commitRename}
                onKeyDown={(e) => {
                  if (isPlainEnter(e)) commitRename();
                  else if (e.key === 'Escape') setDraft(null);
                }}
              />
            ) : (
              <h1
                className={`chat-title display ${isSpecial ? '' : 'is-renameable'}`}
                data-testid="chat-title"
                title={titleHover}
                onClick={isSpecial ? undefined : () => setDraft(row.name ?? '')}
              >
                {title}
              </h1>
            )}
            {/* `working` used to carry a second orange dot here too, but an open
              running chat already shows that in two places at once — the
              sidebar row's badge and the transcript's own "Thinking…" dots at
              its foot — so a third copy right beside the title was one too
              many of the same signal on screen together. Dropped; `permission`
              keeps its pill since that's the only place it shows at all. */}
            {/* What the chat is parked on, from the server's status alone. */}
            {pill ? (
              <span className="waiting-pill" data-testid="waiting-on-you" aria-label={pill.text}>
                <CircleAlert size={14} aria-hidden />
                {pill.text}
              </span>
            ) : null}
            {/* Open in new window sits beside the title (spec/14 § Chat panel
              header) — shown for every chat including special threads. */}
            <button
              type="button"
              className="head-action chat-title-open-window"
              data-testid="action-open-window"
              aria-label="Open chat in new window"
              title="Open chat in new window"
              onClick={() => openChatInNewWindow(row.chatId, location.search)}
            >
              <ExternalLink size={16} aria-hidden />
            </button>
            <button
              type="button"
              className={`head-action chat-title-zen${zen ? ' on' : ''}`}
              data-testid="action-zen"
              aria-label={zen ? 'Leave zen mode' : 'Zen mode'}
              title={
                zen
                  ? shortcutTitle('Leave zen mode', zenGlyphs)
                  : shortcutTitle('Zen mode', zenGlyphs)
              }
              onClick={() => setZenMode(!zen)}
            >
              <YinYangIcon size={16} />
            </button>
            {/* spec/14 § Manager view — the Manager's own settings, one click away. */}
            {row.chatId === SPECIAL_THREAD_IDS.manager ? (
              <button
                type="button"
                className="head-action chat-title-manager-settings"
                data-testid="action-manager-settings"
                aria-label="Manager settings"
                title="Manager settings"
                onClick={() => navigate('/settings/manager')}
              >
                <Settings size={16} aria-hidden />
              </button>
            ) : null}
            {/* spec/09 § Reaching the user — flipped for an hour or two, so it sits on the Manager, not in Settings. */}
            {row.chatId === SPECIAL_THREAD_IDS.manager ? <ReachSwitch /> : null}
          </div>
        </div>

        {/* Far right: Editor, Archive, then the ⋯ overflow (spec/14 § Chat panel
          header). Each carries a hover tooltip NAMING it, and where the action
          has a chord the tooltip carries it too (spec/14 § Discoverability:
          "Hover tooltips also include the shortcut") — Tom, `patch/todo.md` —
          "header tooltips should show their shortcut". Actions with no chord
          show the bare name; a tooltip never explains what the button does. */}
        <div className="chat-head-actions" data-testid="chat-head-actions">
          {group ? <GroupTools chatId={row.chatId} groupId={group.groupId} /> : null}
          <div className="head-action-rail" data-testid="head-action-rail">
            {group || !editorOn ? null : (
              <button
                type="button"
                className="head-action"
                data-testid="action-editor"
                aria-label="Editor"
                title={shortcutTitle('Editor', editorGlyphs)}
                onClick={toggleEditor}
              >
                <Edit3 size={ICON} aria-hidden />
              </button>
            )}
            <button
              type="button"
              className={`head-action${readAll ? ' is-on' : ''}`}
              data-testid="action-read-all"
              aria-label="Read everything aloud"
              aria-pressed={readAll}
              title={readAll ? 'Reading everything aloud — click to stop' : 'Read everything aloud'}
              onClick={() => setReadAll(!readAll)}
            >
              <Volume2 size={ICON} aria-hidden />
            </button>
            {/* spec/14 § Side threads panel — "A Threads icon in the chat
              header opens the panel with all this chat's side threads."
              Absent until the chat actually has one. */}
            {sideThreadBranches.length > 0 ? (
              <button
                type="button"
                className="head-action"
                data-testid="action-threads"
                aria-label="Threads"
                title="Threads"
                onClick={() => {
                  const target =
                    threadsActiveTab !== undefined &&
                    sideThreadBranches.some((b) => b.branchId === threadsActiveTab)
                      ? threadsActiveTab
                      : sideThreadBranches[sideThreadBranches.length - 1]!.branchId;
                  openThread(row.chatId, target);
                }}
              >
                <GitFork size={ICON} aria-hidden />
              </button>
            ) : null}
            {/* Archive (spec/04 § Lifecycle) — the default single-click way to take
            a finished chat off the active list, and the way back. Special
            threads hold fixed slots and can't be archived. */}
            {isSpecial ? null : (
              <button
                type="button"
                className={`head-action ${archived ? 'is-archived' : ''}`}
                data-testid="action-archive"
                aria-label={archived ? 'Unarchive chat' : 'Archive chat'}
                aria-pressed={archived}
                title={shortcutTitle(archived ? 'Unarchive' : 'Archive', archiveGlyphs)}
                onClick={toggleArchive}
              >
                {archived ? (
                  <PackageOpen size={ICON} aria-hidden />
                ) : (
                  <Archive size={ICON} aria-hidden />
                )}
              </button>
            )}
            {/* Overflow — everything else: Tools and (regular chats) Snooze,
            Move to… and the destructive Delete; (special threads) Disable
            and Clear context. Kept off the rail so none of these is the icon
            next to the one reached for every day. */}
            <span className="head-menu-wrap">
              <button
                type="button"
                ref={menuTriggerRef}
                className="head-action"
                data-testid="action-more"
                aria-label="More actions"
                aria-expanded={menuOpen}
                title="More"
                onClick={() => setMenuOpen(!menuOpen)}
              >
                <MoreHorizontal size={ICON} aria-hidden />
              </button>
              {menuOpen ? (
                <div className="head-menu" data-testid="head-menu" role="menu" ref={menuRef}>
                  {group ? (
                    <button
                      type="button"
                      className="head-menu-item"
                      data-testid="action-new-tab"
                      role="menuitem"
                      onClick={(e) => {
                        setMenuOpen(false);
                        openNewTab(e);
                      }}
                    >
                      <Plus size={14} aria-hidden />
                      New tab…
                    </button>
                  ) : null}
                  {/* Tools — opens the per-chat Tools sidebar on the right (§
                  Tools panel): what the agent can call, what each does, its
                  definition, and per-chat on/off switches. Every chat gets
                  it; a special thread runs an agent with tools like any
                  other. */}
                  <button
                    type="button"
                    className="head-menu-item"
                    data-testid="action-tools"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      setToolsPanelChatId(row.chatId);
                    }}
                  >
                    <Wrench size={14} aria-hidden />
                    Tools
                  </button>
                  <button
                    type="button"
                    className="head-menu-item"
                    data-testid="action-set-goal"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      void promptGoal();
                    }}
                  >
                    <Target size={14} aria-hidden />
                    Set goal…
                  </button>
                  <button
                    type="button"
                    className="head-menu-item"
                    data-testid="action-copy-chat-id"
                    role="menuitem"
                    onClick={copyChatId}
                  >
                    <Copy size={14} aria-hidden />
                    Copy chat ID
                  </button>
                  <button
                    type="button"
                    className="head-menu-item"
                    data-testid="action-set-wake"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      setWakeOpen(true);
                    }}
                  >
                    <Clock size={14} aria-hidden />
                    Loop or wake…
                  </button>
                  {canAddTasks ? (
                    <button
                      type="button"
                      className="head-menu-item"
                      data-testid="action-add-tasks"
                      role="menuitem"
                      onClick={addTasks}
                    >
                      <ListPlus size={14} aria-hidden />
                      Add tasks
                    </button>
                  ) : null}
                  {isSpecial ? (
                    <>
                      {/* Disable (spec/06 § Disabled) — Speakers' "off" switch.
                      The Manager's is the Auto manager toggle at the top of
                      its chat (ManagerBar). */}
                      {canDisable ? (
                        <button
                          type="button"
                          className="head-menu-item"
                          data-testid="action-disable"
                          role="menuitem"
                          onClick={() => {
                            setMenuOpen(false);
                            void toggleDisabled();
                          }}
                        >
                          <Power size={14} aria-hidden />
                          {row.disabled ? 'Enable' : 'Disable'}
                        </button>
                      ) : null}
                      {/* Clear context (spec/06 § Session rotation) — the manual
                      version of the overnight rotation: retire the
                      accumulated session and start fresh with a handoff
                      digest. Only special threads run long enough to need
                      this; an ordinary chat's equivalent is a new chat. */}
                      <button
                        type="button"
                        className="head-menu-item"
                        data-testid="action-clear-context"
                        role="menuitem"
                        onClick={() => {
                          setMenuOpen(false);
                          void clearContext();
                        }}
                      >
                        <Eraser size={14} aria-hidden />
                        Clear context
                      </button>
                    </>
                  ) : (
                    <>
                      {/* Snooze (spec/04 § Snooze) — take the chat off the
                      active list until a chosen moment, then it comes back
                      on its own. */}
                      <div
                        className="head-menu-snooze"
                        data-testid="menu-snooze-row"
                        onClick={() => setMenuOpen(false)}
                      >
                        <SnoozeMenu row={row} iconSize={14} label="Snooze" />
                      </div>
                      {canHide ? (
                        <button
                          type="button"
                          className="head-menu-item"
                          data-testid="action-hide"
                          role="menuitem"
                          onClick={() => {
                            setMenuOpen(false);
                            void hide();
                          }}
                        >
                          <EyeOff size={14} aria-hidden />
                          Hide
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="head-menu-item"
                        data-testid="action-move"
                        role="menuitem"
                        onClick={() => {
                          setMenuOpen(false);
                          setMoveOpen(true);
                        }}
                      >
                        <ArrowRightLeft size={14} aria-hidden />
                        Move to…
                      </button>
                      <button
                        type="button"
                        className="head-menu-item danger"
                        data-testid="action-delete"
                        role="menuitem"
                        onClick={handleDelete}
                      >
                        <DeleteIcon size={14} />
                        Delete
                      </button>
                    </>
                  )}
                </div>
              ) : null}
            </span>
          </div>
          {/* Hamburger — a second rendering of every action above as a labelled
          list, swapped in for `.head-action-rail` by the `@container` rule on
          `.chat-head-actions` (index.css) once the row's own width can't fit
          the icons cleanly. Hidden by default; CSS is what shows it. */}
          <div className="head-hamburger" data-testid="head-hamburger">
            <button
              type="button"
              ref={hamburgerTriggerRef}
              className="head-action"
              data-testid="action-hamburger"
              aria-label="Menu"
              aria-expanded={hamburgerOpen}
              title="Menu"
              onClick={() => setHamburgerOpen((v) => !v)}
            >
              <Menu size={ICON} aria-hidden />
            </button>
            {hamburgerOpen ? (
              <div
                className="head-menu head-hamburger-menu"
                data-testid="head-hamburger-menu"
                role="menu"
                ref={hamburgerMenuRef}
              >
                {editorOn ? (
                  <button
                    type="button"
                    className="head-menu-item"
                    data-testid="hamburger-editor"
                    role="menuitem"
                    onClick={() => {
                      setHamburgerOpen(false);
                      toggleEditor();
                    }}
                  >
                    <Edit3 size={14} aria-hidden />
                    Editor
                  </button>
                ) : null}
                {filesOn ? (
                  <button
                    type="button"
                    className="head-menu-item"
                    data-testid="quicklink-files"
                    role="menuitem"
                    onClick={() => {
                      setHamburgerOpen(false);
                      useLayoutStore
                        .getState()
                        .toggleTab({ kind: 'page', page: 'files', chatId: row.chatId });
                    }}
                  >
                    Files
                  </button>
                ) : null}
                {terminalOn ? (
                  <button
                    type="button"
                    className="head-menu-item"
                    data-testid="quicklink-terminal"
                    role="menuitem"
                    onClick={() => {
                      setHamburgerOpen(false);
                      useLayoutStore.getState().toggleTab({ kind: 'terminal', chatId: row.chatId });
                    }}
                  >
                    Terminal
                  </button>
                ) : null}
                {group ? (
                  <button
                    type="button"
                    className="head-menu-item"
                    data-testid="hamburger-new-tab"
                    role="menuitem"
                    onClick={(e) => {
                      setHamburgerOpen(false);
                      openNewTab(e);
                    }}
                  >
                    <Plus size={14} aria-hidden />
                    New tab…
                  </button>
                ) : null}
                <button
                  type="button"
                  className="head-menu-item head-menu-phone-only"
                  data-testid="hamburger-open-window"
                  role="menuitem"
                  onClick={() => {
                    setHamburgerOpen(false);
                    openChatInNewWindow(row.chatId, location.search);
                  }}
                >
                  <ExternalLink size={14} aria-hidden />
                  Open in new window
                </button>
                <button
                  type="button"
                  className="head-menu-item head-menu-phone-only"
                  data-testid="hamburger-zen"
                  role="menuitem"
                  onClick={() => {
                    setHamburgerOpen(false);
                    setZenMode(!zen);
                  }}
                >
                  <YinYangIcon size={14} />
                  Zen mode
                </button>
                <button
                  type="button"
                  className="head-menu-item"
                  data-testid="hamburger-tools"
                  role="menuitem"
                  onClick={() => {
                    setHamburgerOpen(false);
                    setToolsPanelChatId(row.chatId);
                  }}
                >
                  <Wrench size={14} aria-hidden />
                  Tools
                </button>
                <button
                  type="button"
                  className="head-menu-item"
                  data-testid="hamburger-set-goal"
                  role="menuitem"
                  onClick={() => {
                    setHamburgerOpen(false);
                    void promptGoal();
                  }}
                >
                  <Target size={14} aria-hidden />
                  Set goal…
                </button>
                {canAddTasks ? (
                  <button
                    type="button"
                    className="head-menu-item"
                    data-testid="hamburger-add-tasks"
                    role="menuitem"
                    onClick={addTasks}
                  >
                    <ListPlus size={14} aria-hidden />
                    Add tasks
                  </button>
                ) : null}
                {sideThreadBranches.length > 0 ? (
                  <button
                    type="button"
                    className="head-menu-item"
                    data-testid="hamburger-threads"
                    role="menuitem"
                    onClick={() => {
                      setHamburgerOpen(false);
                      const target =
                        threadsActiveTab !== undefined &&
                        sideThreadBranches.some((b) => b.branchId === threadsActiveTab)
                          ? threadsActiveTab
                          : sideThreadBranches[sideThreadBranches.length - 1]!.branchId;
                      openThread(row.chatId, target);
                    }}
                  >
                    <GitFork size={14} aria-hidden />
                    Threads
                  </button>
                ) : null}
                {isSpecial ? null : (
                  <div
                    className="head-menu-snooze"
                    data-testid="hamburger-snooze-row"
                    onClick={() => setHamburgerOpen(false)}
                  >
                    <SnoozeMenu row={row} iconSize={14} label="Snooze" />
                  </div>
                )}
                {isSpecial ? null : (
                  <button
                    type="button"
                    className="head-menu-item"
                    data-testid="hamburger-archive"
                    role="menuitem"
                    onClick={() => {
                      setHamburgerOpen(false);
                      void toggleArchive();
                    }}
                  >
                    {archived ? (
                      <PackageOpen size={14} aria-hidden />
                    ) : (
                      <Archive size={14} aria-hidden />
                    )}
                    {archived ? 'Unarchive' : 'Archive'}
                  </button>
                )}
                {canHide ? (
                  <button
                    type="button"
                    className="head-menu-item"
                    data-testid="hamburger-hide"
                    role="menuitem"
                    onClick={() => {
                      setHamburgerOpen(false);
                      void hide();
                    }}
                  >
                    <EyeOff size={14} aria-hidden />
                    Hide
                  </button>
                ) : null}
                {isSpecial && canDisable ? (
                  <button
                    type="button"
                    className="head-menu-item"
                    data-testid="hamburger-disable"
                    role="menuitem"
                    onClick={() => {
                      setHamburgerOpen(false);
                      void toggleDisabled();
                    }}
                  >
                    <Power size={14} aria-hidden />
                    {row.disabled ? 'Enable' : 'Disable'}
                  </button>
                ) : null}
                {isSpecial ? (
                  <button
                    type="button"
                    className="head-menu-item"
                    data-testid="hamburger-clear-context"
                    role="menuitem"
                    onClick={() => {
                      setHamburgerOpen(false);
                      void clearContext();
                    }}
                  >
                    <Eraser size={14} aria-hidden />
                    Clear context
                  </button>
                ) : null}
                {isSpecial ? null : (
                  <button
                    type="button"
                    className="head-menu-item"
                    data-testid="hamburger-move"
                    role="menuitem"
                    onClick={() => {
                      setHamburgerOpen(false);
                      setMoveOpen(true);
                    }}
                  >
                    <ArrowRightLeft size={14} aria-hidden />
                    Move to…
                  </button>
                )}
                {isSpecial ? null : (
                  <button
                    type="button"
                    className="head-menu-item danger"
                    data-testid="hamburger-delete"
                    role="menuitem"
                    onClick={() => {
                      setHamburgerOpen(false);
                      void handleDelete();
                    }}
                  >
                    <DeleteIcon size={14} />
                    Delete
                  </button>
                )}
              </div>
            ) : null}
          </div>
        </div>
        {group?.onClose ? (
          <button
            type="button"
            className="head-action group-close"
            aria-label="Close group"
            title="Close group"
            data-testid="group-close"
            onClick={group.onClose}
          >
            <X size={14} aria-hidden />
          </button>
        ) : null}
        {group ? (
          <GroupNewTabMenu
            groupId={group.groupId}
            anchor={newTabMenu.anchor}
            onClose={newTabMenu.close}
          />
        ) : null}
        {moveOpen ? <MoveChatModal row={row} onClose={() => setMoveOpen(false)} /> : null}
        {goalOpen ? (
          <GoalEditor
            goal={row.goal ?? null}
            chatId={row.chatId}
            plan={planOf(row)}
            onSave={saveGoal}
            onSaveAndSnooze={(d) => saveGoal(d, true)}
            onClose={() => setGoalOpen(false)}
          />
        ) : null}
        {wakeOpen ? <WakeEditModal chatId={row.chatId} onClose={() => setWakeOpen(false)} /> : null}
      </header>
    </>
  );
}
