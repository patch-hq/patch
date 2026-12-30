import { formatWhen } from '../../lib/formatDateTime.js';
import type { JSX } from 'react';
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { type ChatBranch, count, errorCopy, splitQuoteLines } from '@patch/wire';
import {
  type ChatEventEntry,
  linkChipTokens,
  ownThreadEvents,
  useChatStore,
  useExperimental,
  usePreference,
} from '@patch/client';
import { api } from '../../api/rest.js';
import { SkillRefChatContext } from '../../components/SkillRef.js';
import { useUiStore } from '../../stores/uiStore.js';
import { copyImageToClipboard } from '../../lib/copyImage.js';
import { Markdown } from '../../components/Markdown.js';
import { openExistingSideThread } from '../../lib/sideThreadActions.js';
import { Copy, X, Check, LoaderCircle, Volume2, Square } from 'lucide-react';
import { ToolDisclosure } from '../../components/ToolDisclosure.js';
import { useReadAloud } from '../../lib/readAloud.js';

// Long user messages collapse (accordion).
export const LONG_MESSAGE_LINE_THRESHOLD = 8;

export const LONG_MESSAGE_CHAR_THRESHOLD = 600;

/** A message's markdown. */
export function MessageMarkdown({
  role,
  chatId,
  content,
  streaming,
}: {
  role: string | undefined;
  chatId: string;
  content: string;
  streaming: boolean;
}): JSX.Element {
  if (role === 'user') {
    return <UserMarkdown chatId={chatId} content={content} streaming={streaming} />;
  }
  return (
    <SkillRefChatContext.Provider value={chatId}>
      <Markdown content={content} streaming={streaming} />
    </SkillRefChatContext.Provider>
  );
}

/** A message the user sent: the skills and files it names are drawn as chips. */
function UserMarkdown({
  chatId,
  content,
  streaming,
}: {
  chatId: string;
  content: string;
  streaming: boolean;
}): JSX.Element {
  const folder = useChatStore((st) => st.chats[chatId]?.folder ?? '');
  const hostId = useChatStore((st) => st.chats[chatId]?.hostId ?? '');
  const mayNameSkill = /(^|\s)\/[A-Za-z]/.test(content);
  const { data } = useQuery({
    queryKey: ['skills', folder, hostId],
    queryFn: () => api.skills(folder, hostId),
    enabled: mayNameSkill && folder.trim() !== '' && hostId.trim() !== '',
  });
  const linked = linkChipTokens(content, new Set(data?.skills ?? []));
  return (
    <SkillRefChatContext.Provider value={chatId}>
      <Markdown content={linked} streaming={streaming} />
    </SkillRefChatContext.Provider>
  );
}

/** Hover-strip button: read this message aloud, or stop it while it plays. Absent while Read aloud is off. */
export function MessageReadButton({
  readKey,
  text,
}: {
  readKey: string;
  text: string;
}): JSX.Element | null {
  const enabled = useExperimental('experimentalReadAloud');
  const playing = useReadAloud((st) => st.speaking === readKey);
  const loading = useReadAloud((st) => st.speaking === readKey && st.loading);
  if (!enabled) return null;
  const label = playing ? 'Stop reading' : 'Read aloud';
  const Icon = loading ? LoaderCircle : playing ? Square : Volume2;
  return (
    <button
      type="button"
      className="msg-read"
      data-testid="msg-read-trigger"
      data-state={loading ? 'loading' : playing ? 'playing' : 'idle'}
      aria-label={label}
      title={label}
      onClick={() => {
        if (playing) useReadAloud.getState().stop();
        else useReadAloud.getState().speak(readKey, text);
      }}
    >
      <Icon size={14} className={loading ? 'status-spinner' : undefined} aria-hidden="true" />
    </button>
  );
}

/** Hover-revealed copy button in the message gutter. */
/** Where a turn was stopped or cut off by a newer message. */

export function TurnStopMarker({
  text,
  onContinueTurn,
}: {
  text: string;
  onContinueTurn: (() => void) | undefined;
}): JSX.Element {
  // Stopped: Continue nudges with a fresh turn rather than resubmitting text the agent already has in context.
  return (
    <div className="turn-divider" data-testid="turn-stopped" role="separator">
      <span className="lbl">{text}</span>
      <span className="rule" />
      {onContinueTurn ? (
        <button
          type="button"
          className="turn-divider-act"
          data-testid="turn-stopped-continue"
          onClick={() => onContinueTurn()}
        >
          Continue
        </button>
      ) : null}
    </div>
  );
}

/** Copies the image at `url` to the clipboard; the outcome shows as a notice or an error. */
export function CopyImageButton({
  url,
  className,
}: {
  url: string;
  className: string;
}): JSX.Element {
  return (
    <button
      type="button"
      className={className}
      data-testid="copy-image"
      aria-label="Copy image"
      title="Copy image"
      onClick={(e) => {
        e.stopPropagation();
        copyImageToClipboard(url).then(
          () => useUiStore.getState().pushOk('Copied'),
          (err: Error) =>
            useUiStore.getState().pushError(errorCopy.failed('copy'), { detail: err }),
        );
      }}
    >
      <Copy size={14} aria-hidden />
    </button>
  );
}

export function MessageCopyButton({ text }: { text: string }): JSX.Element {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const settle = (next: 'copied' | 'failed'): void => {
    setState(next);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState('idle'), 2000);
  };
  const label = state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed' : 'Copy';
  const Icon = state === 'copied' ? Check : state === 'failed' ? X : Copy;
  return (
    <button
      type="button"
      className="msg-copy"
      data-testid="msg-copy-trigger"
      data-state={state}
      aria-label={label}
      title={label}
      onClick={() => {
        void Promise.resolve()
          .then(() => navigator.clipboard.writeText(text))
          .then(
            () => settle('copied'),
            () => settle('failed'),
          );
      }}
    >
      <Icon size={14} aria-hidden="true" />
    </button>
  );
}

/** A small note naming the hook(s) that advised on this message, expandable to each one's analysis. */
export function HookAdviseNote({
  advise,
}: {
  advise: NonNullable<ChatEventEntry['hookAdvise']>;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <div className="msg-hook-advise" data-testid="msg-hook-advise">
      <button
        type="button"
        className="msg-hook-advise-toggle"
        data-testid="msg-hook-advise-toggle"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {advise.map((a) => a.hookName).join(', ')}
      </button>
      {open ? (
        <div className="msg-hook-advise-body" data-testid="msg-hook-advise-body">
          {advise.map((a) => (
            <div key={a.hookId}>{a.analysis}</div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** "Side thread · N messages · running" marker under a message that has a side thread forked from it. */
export function SideThreadMarker({
  chatId,
  branch,
}: {
  chatId: string;
  branch: ChatBranch;
}): JSX.Element {
  const needsYou = useChatStore(
    (s) => (s.sideThreadPermissions[`${chatId}::${branch.branchId}`]?.length ?? 0) > 0,
  );
  const { data } = useQuery({
    queryKey: ['side-thread-history', chatId, branch.branchId],
    queryFn: () => api.getChatHistory(chatId, { branchId: branch.branchId }),
    refetchInterval: branch.running ? 2000 : false,
  });
  const messageCount = ownThreadEvents(
    (data?.events ?? []) as Array<{ seq: number }>,
    branch.forkFromSeq,
  ).length;
  const status = needsYou ? 'needs you' : branch.running ? 'running' : null;
  const dotClass = needsYou ? 'stp-dot-needs-you' : branch.running ? 'stp-dot-running' : '';
  return (
    <button
      type="button"
      className="tag tag-accent msg-side-thread-marker"
      data-testid={`side-thread-marker-${branch.branchId}`}
      onClick={() => openExistingSideThread(chatId, branch.branchId)}
    >
      <span className={`stp-dot ${dotClass}`} aria-hidden="true" />
      Side thread{messageCount > 0 ? ` · ${count(messageCount, 'message')}` : ''}
      {status ? ` · ${status}` : ''}
    </button>
  );
}

/** A note's text. */
export function SystemContextText({ text }: { text: string }): JSX.Element {
  return (
    <div className="system-context-text">
      {splitQuoteLines(text).map((run, i) =>
        run.quote ? (
          <blockquote key={i} className="system-context-quote">
            {run.text}
          </blockquote>
        ) : (
          <span key={i}>{run.text}</span>
        ),
      )}
    </div>
  );
}

/** Claude Code's OWN provider-level context this chat has received. */
export function ProviderContextPanel({ chatId }: { chatId: string }): JSX.Element | null {
  const verbosity = usePreference((p) => p.providerContextVerbosity);
  const context = useChatStore((s) => s.providerContext[chatId]);
  const entries = Object.entries(context ?? {}).sort(([, a], [, b]) => a.firstSeq - b.firstSeq);
  if (entries.length === 0 || verbosity === 'off') return null;
  return (
    <div className="provider-context-panel" data-testid="provider-context-panel">
      {entries.map(([providerType, entry]) => (
        <ToolDisclosure
          key={providerType}
          testid="provider-context"
          variant="system-context"
          summary={entry.count > 1 ? `${entry.label} ×${entry.count}` : entry.label}
          detail={<SystemContextText text={entry.text} />}
          defaultOpen={verbosity === 'full'}
        />
      ))}
    </div>
  );
}

/** How many times a turn went round again, in words: one and two as words, more as a count. */
export function retriedLabel(retries: number): string {
  if (retries === 1) return 'Retried once';
  if (retries === 2) return 'Retried twice';
  return `Retried ${retries} times`;
}

/** The real time a message arrived, for the per-message meta strip. */
export function formatMessageTime(at: number, now: number = Date.now()): string {
  return formatWhen(at, now);
}
