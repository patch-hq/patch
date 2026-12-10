// The slim bar at the top of a chat tab's content: where the chat runs on the left;
// its tools, read-aloud, archive and the ⋯ menu on the right. The chat's title is
// its tab; renaming is in the tab's menu and the ⋯ menu.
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
  Volume2,
} from 'lucide-react';
import { SPECIAL_THREAD_IDS, headerPill } from '@patch/wire';
import { folderLabel } from '../lib/folderLabel.js';
import { toggleRef, openRef } from '../lib/open.js';
import { useReadAloud } from '../lib/readAloud.js';
import { shortcutTitle, useActionGlyphs } from '../lib/shortcuts.js';
import { findByRef } from '../model/select.js';
import type { Ref } from '../model/types.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { useExperimental } from '../stores/preferencesStore.js';
import type { ChatRow } from '../stores/types.js';
import { isSpecialThread, toggleArchive, useChatMenu } from './chatActions.js';
import { ContextMenu, useContextMenu } from './ContextMenu.js';
import { ReachSwitch } from './ReachSwitch.js';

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
  const open = useLayoutStore((s) => findByRef(s, tabRef) !== undefined);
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
      <span className="group-tool-label">{label}</span>
    </button>
  );
}

export function ChatBar({ row }: { row: ChatRow }): JSX.Element {
  const { chatId } = row;
  const special = isSpecialThread(chatId);
  const filesOn = useExperimental('experimentalFiles');
  const terminalOn = useExperimental('experimentalTerminal');
  const terminalGlyphs = useActionGlyphs('toggleTerminal');
  const archiveGlyphs = useActionGlyphs('archiveCurrent');
  const readAll = useReadAloud((s) => s.readAll);
  const setReadAll = useReadAloud((s) => s.setReadAll);
  const host = usePresenceStore((s) => s.hosts[row.hostId]?.host?.hostName ?? row.hostId).trim();
  const pill = headerPill(row.chatStatus);
  const archived = row.status === 'archived';
  const more = useContextMenu();
  const { items, dialogs } = useChatMenu(row);
  const where = [special ? null : folderLabel(row.folder), special || host === '' ? null : host]
    .filter((p): p is string => p !== null)
    .join(' · ');
  return (
    <header className="chat-bar" data-testid="chat-head">
      <span className="chat-bar-where" data-testid="chat-bar-where">
        {where}
      </span>
      {pill ? (
        <span className="waiting-pill" data-testid="waiting-on-you" aria-label={pill.text}>
          <CircleAlert size={14} aria-hidden />
          {pill.text}
        </span>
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
        {filesOn ? (
          <ToolButton
            tabRef={{ kind: 'files', chatId }}
            label="Files"
            icon={<Folder size={16} aria-hidden />}
          />
        ) : null}
        {filesOn || terminalOn ? (
          <ToolButton
            tabRef={{ kind: 'browser', chatId }}
            label="Browser"
            icon={<Globe size={16} aria-hidden />}
          />
        ) : null}
        {terminalOn ? (
          <ToolButton
            tabRef={{ kind: 'terminal', chatId }}
            label="Terminal"
            chord={terminalGlyphs}
            icon={<SquareTerminal size={16} aria-hidden />}
          />
        ) : null}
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
