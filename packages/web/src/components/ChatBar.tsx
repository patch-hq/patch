// The slim bar at the top of a chat tab's content: the goal on the left; the background
// and artifact counts, tools, archive and the ⋯ menu on the right. The chat's title and where it runs
// are its tab; renaming is in the tab's menu and the ⋯ menu.
import type { JSX } from 'react';
import {
  Archive,
  CircleAlert,
  Folder,
  Globe,
  MoreHorizontal,
  PackageOpen,
  Settings,
  SquareTerminal,
} from 'lucide-react';
import { SPECIAL_THREAD_IDS, goalStateChip, headerPill } from '@patch/wire';
import { useFilesUiStore } from '../files/filesUiStore.js';
import { toggleRef, openRef, openPath } from '../lib/open.js';
import { shortcutTitle, useActionGlyphs } from '../lib/shortcuts.js';
import { findTab } from '../model/select.js';
import type { Ref } from '../model/types.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { type ChatRow, usePresenceStore, useExperimental } from '@patch/client';
import type { ChatStatusView } from '@patch/wire';
import { isSpecialThread, toggleArchive, useChatMenu } from './chatActions.js';
import { CallButton } from './composer/CallControls.js';
import { ContextMenu, useContextMenu } from './ContextMenu.js';
import { ReachSwitch } from './ReachSwitch.js';
import { ChatChips } from './chips/ChatChips.js';
import { FolderTrustChip } from './chips/FolderTrustChip.js';

const ICON = 18;

function ToolButton({
  tabRef,
  label,
  chord,
  icon,
}: {
  tabRef: Ref;
  label: string;
  chord?: string;
  icon: JSX.Element;
}): JSX.Element {
  const open = useLayoutStore((s) => findTab(s, tabRef) !== undefined);
  return (
    <button
      type="button"
      className={`head-action group-tool${open ? ' on' : ''}`}
      data-testid={`chat-tool-${tabRef.kind}`}
      aria-label={label}
      aria-pressed={open}
      title={chord ? shortcutTitle(label, chord) : label}
      onClick={() => toggleRef(tabRef)}
    >
      {icon}
    </button>
  );
}

export function ChatBar({
  row,
  status,
  onArchiveItem,
  onReview,
}: {
  row: ChatRow;
  status: ChatStatusView;
  onArchiveItem: (artifactId: string) => void;
  /** Go to what the chat waits on. */
  onReview: () => void;
}): JSX.Element {
  const { chatId } = row;
  const special = isSpecialThread(chatId);
  const terminalOn = useExperimental('experimentalTerminal');
  const terminalGlyphs = useActionGlyphs('toggleTerminal');
  const archiveGlyphs = useActionGlyphs('archiveCurrent');
  // The goal row already says "Needs you"; the pill is for a chat without that chip.
  const needsYou = row.chatStatus?.state === 'waiting_for_user';
  const goalSaysNeedsYou =
    row.goalSet !== null &&
    row.goalSet !== undefined &&
    goalStateChip(row.goalSet, needsYou)?.label === 'Needs you';
  const pill = goalSaysNeedsYou ? null : headerPill(row.chatStatus);
  const archived = row.status === 'archived';
  const more = useContextMenu();
  const connected = usePresenceStore((s) => s.connection) === 'connected';
  const hostOnline = usePresenceStore((s) => s.hostOnline);
  const voiceDisabled = !connected || !hostOnline;
  const { items, dialogs, editGoal } = useChatMenu(row);
  return (
    <header className="chat-bar" data-testid="chat-head">
      <FolderTrustChip row={row} />
      <ChatChips row={row} status={status} onArchiveItem={onArchiveItem} onEditGoal={editGoal} />
      {pill ? (
        <button
          type="button"
          className="tag tag-permission waiting-pill"
          data-testid="waiting-on-you"
          onClick={onReview}
        >
          <CircleAlert size={14} aria-hidden />
          {pill.text}
        </button>
      ) : null}
      {chatId === SPECIAL_THREAD_IDS.manager ? (
        <>
          <button
            type="button"
            className="head-action"
            data-testid="action-manager-settings"
            aria-label="Manager settings"
            title="Manager settings"
            onClick={() => openRef({ kind: 'settings', page: 'manager' })}
          >
            <Settings size={16} aria-hidden />
          </button>
          <ReachSwitch />
        </>
      ) : null}
      <div className="chat-bar-actions" data-testid="chat-head-actions">
        <span className="chat-bar-call">
          <CallButton
            chatId={chatId}
            iconSize={ICON}
            voiceDisabled={voiceDisabled}
            onOpenVoiceSettings={() => openPath('/settings/voice')}
          />
        </span>
        {row.folder && row.hostId ? (
          <button
            type="button"
            className="head-action group-tool"
            data-testid="chat-tool-files"
            aria-label="Files"
            title="Files"
            onClick={() => useFilesUiStore.getState().showFolder(row.hostId, row.folder)}
          >
            <Folder size={16} aria-hidden />
          </button>
        ) : null}
        <ToolButton
          tabRef={{ kind: 'browser', chatId }}
          label="Browser"
          icon={<Globe size={16} aria-hidden />}
        />
        {terminalOn ? (
          <ToolButton
            tabRef={{ kind: 'terminal', chatId }}
            label="Terminal"
            chord={terminalGlyphs}
            icon={<SquareTerminal size={16} aria-hidden />}
          />
        ) : null}
        {special ? null : (
          <button
            type="button"
            className={`head-action${archived ? ' is-archived' : ''}`}
            data-testid="action-archive"
            aria-label={archived ? 'Unarchive chat' : 'Archive chat'}
            aria-pressed={archived}
            title={shortcutTitle(archived ? 'Unarchive' : 'Archive', archiveGlyphs)}
            onClick={() => void toggleArchive(row)}
          >
            {archived ? (
              <PackageOpen size={ICON} aria-hidden />
            ) : (
              <Archive size={ICON} aria-hidden />
            )}
          </button>
        )}
        <button
          type="button"
          className="head-action"
          data-testid="action-more"
          aria-label="More actions"
          title="More"
          onClick={more.openAt}
        >
          <MoreHorizontal size={ICON} aria-hidden />
        </button>
      </div>
      <ContextMenu
        anchor={more.anchor}
        items={items}
        onClose={more.close}
        label="Chat actions"
        testId="head-menu"
      />
      {dialogs}
    </header>
  );
}
