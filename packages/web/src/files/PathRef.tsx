import { useContext, type JSX, type ReactNode } from 'react';
import { SkillRefChatContext } from '../components/SkillRef.js';
import { openChatFile } from './openFile.js';

/** An absolute path to a file with an extension, optionally followed by `:line`. */
export const HOST_PATH = /^(\/(?:[\w.@+~-]+\/)*[\w.@+~-]+\.[A-Za-z0-9]{1,10})(?::(\d+))?$/;

/** A path in a message: it opens the file beside the chat, at the line when one follows it. */
export function PathRef({ path, children }: { path: string; children: ReactNode }): JSX.Element {
  const chatId = useContext(SkillRefChatContext);
  const match = HOST_PATH.exec(path);
  if (chatId === null || match === null) return <>{children}</>;
  return (
    <button
      type="button"
      className="path-ref"
      data-testid="path-ref"
      onClick={() => openChatFile(chatId, match[1]!, match[2] ? { line: Number(match[2]) } : {})}
    >
      {children}
    </button>
  );
}
