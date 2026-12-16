import type { JSX } from 'react';
import { useContext } from 'react';
import { errorCopy } from '@patch/wire';
import { useChatStore } from '../stores/chatStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { openHostPath } from '../lib/openHostPath.js';
import { SkillRefChatContext } from './SkillRef.js';

/**
 * A host path in a chat message, as a link that opens it. Outside a chat there
 * is no host to open it on, so it is shown as written.
 */
export function PathRef({
  path,
  children,
  code = false,
}: {
  path: string;
  children: JSX.Element;
  code?: boolean;
}): JSX.Element {
  const chatId = useContext(SkillRefChatContext);
  const chat = useChatStore((s) => (chatId ? s.chats[chatId] : undefined));
  if (!chat) return code ? <code className="md-inline-code">{children}</code> : children;
  const link = (
    <button
      type="button"
      className="link-btn md-path-link"
      data-testid="md-path-link"
      title={path}
      onClick={() =>
        void openHostPath(chat, path).catch((err: unknown) =>
          useUiStore.getState().pushError(errorCopy.failed('open'), { detail: err as Error }),
        )
      }
    >
      {children}
    </button>
  );
  return code ? <code className="md-inline-code">{link}</code> : link;
}
