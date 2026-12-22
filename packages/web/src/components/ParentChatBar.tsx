// ParentChatBar — the banner under the header of a chat that another chat
// launched with `patch_spawn`, opening that chat. The sibling of JobBar, which
// does the same for a chat a job launched.
//
// `parentChatId` arrives on `chat.spawned` and never changes. Chats no other
// chat launched have no bar.

import type { JSX } from 'react';
import { useState } from 'react';
import { OpenableButton } from './OpenableLink.js';
import { Banner, BannerDismiss } from './Banner.js';
import { useChatStore } from '@patch/client';

// Chats whose bar the user dismissed, for the life of the page.
const dismissed = new Set<string>();

export function ParentChatBar({
  chatId,
  parentChatId,
  spawnedName,
}: {
  chatId: string;
  parentChatId: string;
  spawnedName?: string;
}): JSX.Element | null {
  const [hidden, setHidden] = useState(dismissed.has(chatId));
  const parentName = useChatStore((s) => s.chats[parentChatId]?.name ?? spawnedName ?? null);
  if (hidden) return null;
  return (
    <Banner
      tone="muted"
      className="banner-chat"
      testId="parent-chat-bar"
      actions={
        <>
          <OpenableButton
            opens={{ kind: 'chat', chatId: parentChatId }}
            className="btn btn-sm"
            data-testid="parent-chat-bar-link"
            title="Open chat"
          >
            Open chat
          </OpenableButton>
          <BannerDismiss
            label="Dismiss"
            testId="parent-chat-bar-dismiss"
            onClick={() => {
              dismissed.add(chatId);
              setHidden(true);
            }}
          />
        </>
      }
    >
      {parentName !== null ? `Started by "${parentName}" chat` : 'Started by another chat'}
    </Banner>
  );
}
