import { useState, type JSX, type ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import type { Connection } from '@patch/client';
import { openRef } from '../../lib/open.js';
import { focusedTab } from '../../model/select.js';
import { newDraft } from '../../model/workspace.js';
import type { RefOf } from '../../model/types.js';
import { ChatRoute } from '../../routes/ChatRoute.js';
import { NewChatRoute } from '../../routes/NewChatRoute.js';
import { useLayoutStore } from '../../stores/layoutStore.js';

interface NewChatTabProps {
  ws?: Connection | null;
  /** What the opener asked for: a folder, host or model to start on. */
  start?: Omit<RefOf<'newChat'>, 'kind'>;
  /** What the tab shows once the first send has promoted it: the real chat, or a marker with its id. */
  chat?: 'route' | 'marker';
  children?: ReactNode;
}

/** A new-chat tab as the app mounts it, inside the shell's router (Connect, Settings links): its content follows the tab's ref, so a send can promote it. */
export function NewChatTab({
  ws = null,
  start = {},
  chat = 'marker',
  children,
}: NewChatTabProps): JSX.Element {
  useState(() => openRef({ ...newDraft(), ...start }));
  const tab = useLayoutStore((s) => focusedTab(s));
  const ref = tab.ref;
  return (
    <MemoryRouter>
      {ref.kind === 'newChat' ? <NewChatRoute tabRef={ref} tabId={tab.id} ws={ws} /> : null}
      {ref.kind === 'chat' && chat === 'route' ? (
        <ChatRoute ws={ws} chatId={ref.chatId} focused initialSeq={null} />
      ) : null}
      {ref.kind === 'chat' && chat === 'marker' ? (
        <div data-testid="navigated" data-chat-id={ref.chatId} />
      ) : null}
      {children}
    </MemoryRouter>
  );
}
