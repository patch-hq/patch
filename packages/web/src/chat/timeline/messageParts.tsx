import { formatWhen } from '../../lib/formatDateTime.js';
import type { JSX } from 'react';
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { type ChatBranch, type SystemContextItem, errorCopy } from '@patch/wire';
import { useChatStore, type TurnEndMark } from '../../stores/chatStore.js';
import { api } from '../../api/rest.js';
import { SkillRefChatContext } from '../../components/SkillRef.js';
import { linkSkillTokens } from '../../lib/skillToken.js';
import { useUiStore } from '../../stores/uiStore.js';
import { copyImageToClipboard } from '../../lib/copyImage.js';
import { usePreferencesStore } from '../../stores/preferencesStore.js';
import type { ChatEventEntry } from '../../stores/chatStore.js';
import { Markdown } from '../../components/Markdown.js';
import { openExistingSideThread, ownThreadEvents } from '../../lib/sideThreadActions.js';
import { turnEndLine } from '@patch/wire';
import { Copy, X, Check, Volume2, Square } from 'lucide-react';
import { ToolDisclosure } from '../../components/ToolDisclosure.js';
import { useReadAloud } from '../../lib/readAloud.js';
import { splitQuoteLines } from '../../lib/quoteLines.js';

// spec/14 § Messages — Long user messages collapse (accordion). Line/char
// thresholds, whichever comes first: a long paste is usually many short
// lines (a list, a log, a stack trace) OR one dense block, so either signal
// alone must trigger the collapse.
export const LONG_MESSAGE_LINE_THRESHOLD = 8;

export const LONG_MESSAGE_CHAR_THRESHOLD = 600;

/**
 * A message's markdown. In a sent user message a `/skill` links to its
 * SKILL.md; the skills query only runs for a message that has a `/word` in it,
 * so ordinary messages cost nothing.
 */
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
  if (role === 'user' && /(^|\s)\/[A-Za-z]/.test(content)) {
    return <UserSkillMarkdown chatId={chatId} content={content} streaming={streaming} />;
  }
  return <Markdown content={content} streaming={streaming} />;
}

function UserSkillMarkdown({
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
  const { data } = useQuery({
    queryKey: ['skills', folder, hostId],
    queryFn: () => api.skills(folder, hostId),
    enabled: folder.trim() !== '' && hostId.trim() !== '',
  });
  const linked = data ? linkSkillTokens(content, new Set(data.skills ?? [])) : content;
  return (
    <SkillRefChatContext.Provider value={chatId}>
      <Markdown content={linked} streaming={streaming} />
    </SkillRefChatContext.Provider>
  );
}

/** Hover-strip button: read this message aloud, or stop it while it plays. */
export function MessageReadButton({
  readKey,
  text,
}: {
  readKey: string;
  text: string;
}): JSX.Element {
  const playing = useReadAloud((st) => st.speaking === readKey);
  const pushError = useUiStore((st) => st.pushError);
  const label = playing ? 'Stop reading' : 'Read aloud';
  return (
    <button
      type="button"
      className="msg-read"
      data-testid="msg-read-trigger"
      data-state={playing ? 'playing' : 'idle'}
      aria-label={label}
      title={label}
      onClick={() => {
        try {
          if (playing) useReadAloud.getState().stop();
          else useReadAloud.getState().speak(readKey, text);
        } catch (err) {
          console.error('Read aloud failed', err);
          pushError(errorCopy.failed('read aloud'), {
            detail: err instanceof Error ? err.message : String(err),
          });
        }
      }}
    >
      {playing ? <Square size={14} aria-hidden="true" /> : <Volume2 size={14} aria-hidden="true" />}
    </button>
  );
}

/**
 * spec/14 § Messages — hover-revealed copy button in the message gutter. Puts
 * the message's markdown source on the clipboard; the icon becomes a tick for a
 * moment, or a cross when the write fails (NO FALLBACK: a copy that did nothing
 * must say so).
 */
/**
 * spec/14 § Running-turn controls — where a turn was stopped or cut off by a
 * newer message. Drawn in the transcript at the point the turn ended (after
 * whatever the agent had produced), not under the user's message that started
 * it. Muted, not the danger colour: neither is an error.
 */
/** The line the host writes where a restart cut a turn off (spec/12 § Continue). */
export const INTERRUPTION_LINE = 'Turn interrupted by restart';

export function TurnStopMarker({
  mark,
  onContinueTurn,
}: {
  mark: TurnEndMark;
  onContinueTurn: (() => void) | undefined;
}): JSX.Element {
  const line = turnEndLine(mark);
  // Stopped: Continue nudges with a fresh turn rather than resubmitting text
  // the agent already has in context.
  return (
    <div className="turn-divider" data-testid="turn-stopped" role="separator">
      <span className="lbl">{line}</span>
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
            useUiStore.getState().pushError(errorCopy.failed('copy'), { detail: err.message }),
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

/**
 * spec/20-hooks.md § On the user's message — a small note naming the hook(s)
 * that advised on this message, expandable to each one's analysis. This
 * surface's own session only (§ Never reaches the agent): client-local state
 * attached to the sent message, not part of the persisted transcript.
 */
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

/**
 * spec/14 § Side threads panel — "Side thread · N messages · running" marker
 * under a message that has a side thread forked from it. The message count
 * is read through the same branch-history query the panel itself uses
 * (`['side-thread-history', chatId, branchId]`), so opening the panel right
 * after costs nothing extra — TanStack Query dedupes the identical key.
 */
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
  const count = ownThreadEvents(
    (data?.events ?? []) as Array<{ seq: number }>,
    branch.forkFromSeq,
  ).length;
  const status = needsYou ? 'needs you' : branch.running ? 'running' : null;
  const dotClass = needsYou ? 'stp-dot-needs-you' : branch.running ? 'stp-dot-running' : '';
  return (
    <button
      type="button"
      className="msg-side-thread-marker"
      data-testid={`side-thread-marker-${branch.branchId}`}
      onClick={() => openExistingSideThread(chatId, branch.branchId)}
    >
      <span className={`stp-dot ${dotClass}`} aria-hidden="true" />
      Side thread{count > 0 ? ` · ${count} message${count === 1 ? '' : 's'}` : ''}
      {status ? ` · ${status}` : ''}
    </button>
  );
}

/**
 * A note's text, and the legacy disclosure of records written before notes
 * were their own entries (`systemContext` on a user message): every
 * `<system-reminder>` block that turn carried, collapsed by default. Quiet
 * furniture like `CompactionLine`/`JobTriggerLine`, not a banner: it says
 * nothing unless clicked. New notes render as `note` entries instead.
 */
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

export function SystemContextDisclosures({ items }: { items: SystemContextItem[] }): JSX.Element {
  return (
    <div className="system-context-group" data-testid="system-context-group">
      {items.map((item, i) => (
        <ToolDisclosure
          key={i}
          testid="system-context"
          variant="system-context"
          summary={item.label}
          detail={<SystemContextText text={item.text} />}
        />
      ))}
    </div>
  );
}

/**
 * spec/02 § Provider-level context — Claude Code's OWN provider-level context
 * this chat has received (environment, model identity, token counts, ...), as
 * distinct from `SystemContextDisclosures` above (Patch's own five
 * hand-injected reminders, captured per-turn). Chat-scoped rather than
 * per-message: one row per `providerType`, upserted in place as it recurs
 * (`ChatRow.providerContext` — a token-count reminder alone can fire hundreds
 * of times in a session, so this is never "one row per occurrence"). Sits
 * with the chat's other standing banners (GoalBanner, ReminderBanner, ...)
 * above the transcript — sorted by first sighting, so a row's position never
 * jumps as it updates. `null` when the chat has received none.
 */
export function ProviderContextPanel({
  row,
}: {
  row: import('../../stores/types.js').ChatRow;
}): JSX.Element | null {
  const verbosity = usePreferencesStore((s) => s.preferences.providerContextVerbosity);
  const entries = Object.entries(row.providerContext ?? {}).sort(
    ([, a], [, b]) => a.firstSeq - b.firstSeq,
  );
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

/** Where in the running turn a mid-turn message reached the agent (spec/04 § Message delivery). */
export function midTurnPositionLabel(step: number | undefined): string {
  return step === undefined || step === 0 ? 'at the start' : `after step ${step}`;
}

/**
 * The real time a message arrived, for the per-message meta strip
 * (`entry.messageAt` — spec/14 § Messages). `HH:MM` when the turn arrived
 * today — the surrounding transcript already gives the day — with the date
 * prepended (`D MMM HH:MM`) when it didn't, so a message from a previous day
 * doesn't read as if it just arrived.
 */
export function formatMessageTime(at: number, now: number = Date.now()): string {
  return formatWhen(at, now);
}
