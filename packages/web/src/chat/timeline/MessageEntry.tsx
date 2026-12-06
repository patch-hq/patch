import type { JSX } from 'react';
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { sendToNewChat, selectionWithin } from '../../lib/sendToNewChat.js';
import { quoteSelectionIntoComposer } from '../../lib/quoteSelection.js';
import { WAITING_BUBBLE_TEXT } from '@patch/wire';
import { useChatStore } from '../../stores/chatStore.js';
import { usePresenceStore } from '../../stores/presenceStore.js';
import { Composer } from '../../components/Composer.js';
import { discardUpload, retryUpload } from '../../lib/sendQueue.js';
import { MeetingEditChips } from '../../components/MeetingPanel.js';
import type { ChatEventEntry } from '../../stores/chatStore.js';
import { useStreamingMarkdownText } from '../../components/Markdown.js';
import { ContextMenu, useContextMenu } from '../../components/ContextMenu.js';
import { openSideThreadDraft } from '../../lib/sideThreadActions.js';
import { stripControlTokens } from '../../lib/controlTokens.js';
import {
  QUEUE_EDIT_LABEL,
  QUEUE_PROMOTE_LABEL,
  QUEUE_REMOVE_LABEL,
  creditPause,
  queueChip,
  type CreditPause,
} from '@patch/wire';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  GitFork,
  RotateCcw,
  Copy,
  MessageSquarePlus,
  Quote,
  Mic,
  Pencil,
  ArrowUp,
  Clock,
} from 'lucide-react';
import { CloseIcon } from '../../components/icons.js';
import { MessageAttachments } from './MessageAttachments.js';
import { CallMark } from './NoticeLines.js';
import { TurnFailedStatus } from './TurnStatus.js';
import {
  HookAdviseNote,
  LONG_MESSAGE_CHAR_THRESHOLD,
  LONG_MESSAGE_LINE_THRESHOLD,
  MessageCopyButton,
  MessageMarkdown,
  MessageReadButton,
  SideThreadMarker,
  SystemContextDisclosures,
  formatMessageTime,
  midTurnPositionLabel,
  retriedLabel,
} from './messageParts.js';
import { TrackNav } from './trackNav.js';

/**
 * One message turn. Split out of `TimelineEntry` because a USER turn is
 * EDITABLE (spec/04 § Branching) and therefore holds state — hooks can't live
 * behind `TimelineEntry`'s kind branches.
 */
export function MessageEntry({
  entry,
  chatId,
  queuePos,
  queueScope,
  onPromoteHover,
  hostOnline,
  onUnqueue,
  onPromote,
  queuedDraft,
  onQueuedDraft,
  onEditQueued,
  onRetryDelivery,
  onRetryTurn,
  onContinueTurn,
  onEditTurn,
  branchPoint,
  editAnchor,
  onSwitchTrack,
  tracks,
  attemptPageable,
  attemptAt,
  onAttemptAt,
}: {
  entry: ChatEventEntry;
  chatId: string;
  /** 1-based place in the queued block; set only on a queued entry. */
  queuePos?: number;
  queueScope?: 'send' | 'stay';
  onPromoteHover?(localId: string | null): void;
  hostOnline?: boolean;
  onUnqueue?(localId: string): void;
  onPromote?(localId: string): void;
  /**
   * spec/04 ## Message queueing § Edit — the text in this queued message's
   * open editor; absent while it is closed. Owned by `ChatRoute`.
   */
  queuedDraft?: string;
  /** Open (text), update (text) or close (null) this queued message's editor. */
  onQueuedDraft?(localId: string, text: string | null): void;
  /** Save a queued message's edit (`chat.edit_queued_request`). */
  onEditQueued?(entry: ChatEventEntry, text: string): void;
  onRetryDelivery?(localId: string): void;
  onRetryTurn?(entry: ChatEventEntry): void;
  /** spec/14 § Running-turn controls — nudge a `turnStopped` chat onward with a fresh turn. */
  onContinueTurn?(): void;
  /** spec/04 § Forking — whether an edit or a side thread here would fork. */
  branchPoint?: { edit: boolean; side: boolean };
  onEditTurn?(seq: number, text: string): void;
  /** This turn is the one being edited in the main composer (spec/04 § Branching). */
  editAnchor?: boolean;
  onSwitchTrack?(branchId: string): void;
  tracks?: TrackNav;
  /** An attempt of this re-sent turn has replies or a failure to page to. */
  attemptPageable?: boolean;
  /** The attempt the pager is parked on; absent = the last. */
  attemptAt?: number;
  onAttemptAt?(seq: number, idx: number, lastSeq: number): void;
}): JSX.Element {
  // spec/04 ## Message queueing — a queued entry on a chat paused for credit
  // says so. Selected as a primitive so the selector never returns a fresh object.
  const pauseKey = useChatStore((s) => {
    const p = entry.queued ? creditPause(s.chats[chatId] ?? {}) : null;
    return p === null ? undefined : JSON.stringify(p);
  });
  const pause = useMemo(
    () => (pauseKey === undefined ? null : (JSON.parse(pauseKey) as CreditPause)),
    [pauseKey],
  );
  const chip = queueChip({ position: queuePos ?? 1, delivery: entry.delivery, pause });
  // spec/14 § Side threads panel TRIGGER — hover button + right-click "Open
  // side thread" on ANY message, user or agent.
  const sideThreadMenu = useContextMenu();
  const navigate = useNavigate();
  // What "Send to new chat" carries: the selection made inside this message
  // when the menu was opened, else the whole message. Captured on open — by the
  // time an item is clicked the selection may be gone.
  const [menuSelection, setMenuSelection] = useState('');
  // Subscribe to the stable `branchGraphs[chatId]` reference (reassigned only
  // by `chat.branches`) and filter in a memo — a selector that returns a
  // fresh `.filter()` array every render never settles for
  // `useSyncExternalStore`, which re-renders forever comparing it to itself.
  const branchGraphHere = useChatStore((s) => s.branchGraphs[chatId]);
  const sideBranchesHere = useMemo(
    () =>
      (branchGraphHere?.branches ?? []).filter((b) => b.sideThread && b.forkFromSeq === entry.seq),
    [branchGraphHere, entry.seq],
  );
  // spec/04 ## Message queueing § Edit — a QUEUED message opens the same
  // editor, but its text lives in `ChatRoute` (see `queuedEdit` there), since
  // this row is re-keyed the moment the message starts running.
  const isQueuedEdit = entry.queued === true && entry.localId !== undefined && !!onQueuedDraft;
  const draft = isQueuedEdit ? (queuedDraft ?? null) : null;
  const editFolder = useChatStore((st) => st.chats[chatId]?.folder ?? '');
  const editHostId = useChatStore((st) => st.chats[chatId]?.hostId ?? null);
  const setDraft = (text: string | null): void => {
    if (isQueuedEdit) onQueuedDraft!(entry.localId!, text);
  };
  // A queued message's inline edit replaces its text in the queue; emptying it is
  // a remove, which `onEditQueued` decides. A settled turn is edited in the main
  // composer instead (spec/04 § Branching).
  function saveEdit(text: string): void {
    onEditQueued?.(entry, text.trim());
  }
  // spec/14 § Messages — Long user messages collapse (accordion). Plain React
  // state, not persisted: reopening the chat resets to collapsed, same as the
  // `draft` state on this component.
  const [expanded, setExpanded] = useState(false);
  // Control markers render as their UI affordance elsewhere, never as text.
  const text = stripControlTokens(entry.content ?? '');
  // Streaming frames are throttled so the markdown parse stays affordable. A hook: keep above every conditional return.
  const renderedText = useStreamingMarkdownText(text, entry.streaming === true);
  // A voice reply's words not yet said (still to be spoken, or never, after a cut).
  const unspoken = entry.voice && entry.unspoken ? entry.unspoken : undefined;
  // A settled message that is only a control marker strips to empty and is omitted. A streaming one, or an image-only one, still renders.
  const hasAttachments =
    (!!entry.attachments && entry.attachments.length > 0) ||
    (!!entry.localAttachments && entry.localAttachments.length > 0);
  // spec/14 § Messages — Long user messages collapse (accordion). Only a
  // SETTLED user turn qualifies: a still-streaming turn is actively growing,
  // so clamping arriving text would read as broken rather than tidy — it
  // re-evaluates once `entry.streaming` clears. Assistant replies are never
  // clamped; they already render unboxed at full reading measure.
  const isLongUserMessage =
    entry.role === 'user' &&
    !entry.streaming &&
    (text.split('\n').length > LONG_MESSAGE_LINE_THRESHOLD ||
      text.length > LONG_MESSAGE_CHAR_THRESHOLD);
  const collapsed = isLongUserMessage && !expanded;
  // spec/12 § A turn is owed until it settles — every run of THIS turn. A turn
  // run once has no list at all, which is almost all of them.
  const attempts = entry.attempts;
  const attemptCount = attempts?.length ?? 1;
  // The meta strip names where and on what the turn ran: the chat's host and model.
  // That is the chat's agent, so a line the voice spoke carries neither.
  const agentRanTurn = entry.role !== 'user' && entry.messageAt !== undefined && !entry.voice;
  const metaModel = useChatStore((st) => st.chats[chatId]?.model ?? null);
  const metaHost = usePresenceStore((st) => {
    const hostId = useChatStore.getState().chats[chatId]?.hostId ?? '';
    return (st.hosts[hostId]?.host?.hostName ?? hostId).trim();
  });
  // User: "< > to show the retries IF THERE IS FAILED CONTENT". A turn that went
  // round again with nothing to show for the earlier go gets the marker but no
  // pager — arrows onto an empty page are a control that does nothing.
  const pagedAttempts = attempts !== undefined && attemptPageable ? attempts : undefined;
  const attemptIdx = Math.min(attemptAt ?? attemptCount - 1, attemptCount - 1);
  const setAttemptAt = (idx: number): void =>
    onAttemptAt?.(entry.seq, idx, attempts?.[attemptCount - 1]?.seq ?? entry.seq);
  const shownAttempt = pagedAttempts?.[attemptIdx];
  // A voice note appears LIVE (the user, patch/todo.md): its bubble renders the
  // instant the user finishes speaking, before any transcript exists — so an
  // empty-content `transcribing` entry must NOT be dropped by the empty guard.
  if (
    text.length === 0 &&
    !entry.streaming &&
    !hasAttachments &&
    !entry.transcribing &&
    unspoken === undefined
  )
    return <></>;
  // spec/04 § Branching — only a SETTLED user turn is editable. A turn still
  // carrying a `localId` is the optimistic echo of something in flight: it has
  // no place in the transcript yet, so the host has no fork point for it and
  // offering the pencil would promise something it can't do (NO FALLBACK).
  const editable =
    entry.role === 'user' &&
    entry.localId === undefined &&
    !entry.queued &&
    !entry.transcribing &&
    !entry.streaming &&
    // Features follow the provider's declared capability (spec/02 § Provider
    // adapters), and the fork needs a provider id to fork at (spec/04 § Forking).
    branchPoint?.edit === true &&
    onEditTurn !== undefined;
  // spec/14 § Side threads panel TRIGGER — "Hovering any message (user or
  // agent)". Same settled-turn restriction as the edit pencil (above), minus
  // the user-only role check: a seq the host has no persisted record of yet
  // has no fork point to hang a side thread off (NO FALLBACK).
  const settledTurn =
    (entry.role === 'user' || entry.role === 'assistant') &&
    entry.localId === undefined &&
    !entry.queued &&
    !entry.transcribing &&
    !entry.streaming &&
    text.length > 0;
  // A side thread is a branch at a turn: offered only where the provider
  // declares it and the entry gives the fork a provider id (spec/04 § Side threads).
  const canSideThread = settledTurn && branchPoint?.side === true;
  // A settled turn can be retried from the hover button or the context menu —
  // same settled-turn rule as the side-thread trigger. A user turn is sent again
  // as a brand new turn (spec/12 § turn retry); an assistant reply re-runs the
  // user turn it answered.
  const canRetry = settledTurn && onRetryTurn !== undefined;
  // Copy needs only some text on a user or agent turn; unlike side thread and
  // retry it has no persisted-seq requirement, so a streaming reply can be copied.
  const canCopy =
    (entry.role === 'user' || entry.role === 'assistant') && !entry.transcribing && text.length > 0;
  const canRead = entry.role === 'assistant' && !entry.streaming && text.length > 0;
  const readKey = `${chatId}:${entry.seq}`;
  return (
    <div
      className={`msg msg-${entry.role}${entry.streaming ? ' streaming' : ''}${entry.queued ? ' queued' : ''}${entry.queued && queueScope ? ` scope-${queueScope}` : ''}${entry.queued && draft !== null ? ' queued-editing' : ''}${entry.deliveryPending || entry.upload ? ' sending' : ''}${entry.deliveryFailed || entry.turnFailed ? ' delivery-failed' : ''}${entry.transcribing ? ' transcribing' : ''}${entry.voice ? ' voice' : ''}${isLongUserMessage ? ' collapsible' : ''}${collapsed ? ' collapsed' : ''}${editable && draft === null ? ' has-edit' : ''}${editAnchor ? ' msg-edit-anchor' : ''}`}
      {...(settledTurn
        ? {
            onContextMenu: (e: React.MouseEvent<HTMLDivElement>) => {
              // A link keeps the platform's own menu (Copy Link Address, Open Link in
              // Patch/Browser): this menu's Copy would take the whole message.
              if ((e.target as Element).closest?.('a[href]')) return;
              setMenuSelection(selectionWithin(e.currentTarget));
              sideThreadMenu.openAt(e);
            },
          }
        : {})}
      data-testid="msg"
      data-seq={entry.seq}
      data-message-at={entry.messageAt}
      data-streaming={entry.streaming ? 'true' : undefined}
      data-queued={entry.queued ? 'true' : undefined}
      data-paused={entry.queued && pause ? 'true' : undefined}
      data-queue-scope={entry.queued ? queueScope : undefined}
      data-delivery-pending={entry.deliveryPending ? 'true' : undefined}
      data-waiting={entry.deliveryPending && !entry.queued && !hostOnline ? 'true' : undefined}
      data-delivery-failed={entry.deliveryFailed ? 'true' : undefined}
      data-turn-failed={entry.turnFailed ? 'true' : undefined}
      data-transcribing={entry.transcribing ? 'true' : undefined}
    >
      {/* Live voice-note placeholder: the bubble is up while the clip is still
          being transcribed. An animated mic + "Transcribing…" reads as live
          feedback; it is replaced in place by the recognised text. */}
      {entry.transcribing ? (
        <div className="content transcribing" data-testid="msg-transcribing" aria-live="polite">
          <Mic size={14} aria-hidden="true" />
          <span className="transcribing-label">Transcribing…</span>
        </div>
      ) : null}
      {/* B1 (DESKTOP-REVIEW): don't render the text bubble when there's no
          text — an image-only message would otherwise show an empty
          accent-tint bubble. A still-streaming turn keeps the bubble (its
          caret + arriving text belong there). */}
      {/* spec/04 § Branching — editing a turn opens it in place. Saving forks a
          new track from it; cancelling puts the turn back untouched. */}
      {draft !== null ? (
        <Composer
          chatId={chatId}
          hostId={editHostId}
          folder={editFolder}
          initialValue={draft}
          onValueChange={setDraft}
          onSend={() => {
            throw new Error('an edit composer does not send');
          }}
          edit={{
            onSave: saveEdit,
            onCancel: () => setDraft(null),
            allowEmpty: isQueuedEdit,
          }}
        />
      ) : text.length > 0 || entry.streaming || unspoken !== undefined ? (
        <>
          <div className={entry.voice ? 'msg-voice-row' : 'msg-content-row'}>
            {entry.voice ? <CallMark /> : null}
            <div
              className={`content md${collapsed ? ' clamped' : ''}${isQueuedEdit ? ' queued-editable' : ''}${unspoken !== undefined ? ' has-unspoken' : ''}`}
              data-testid="msg-content"
              // spec/04 ## Message queueing § Edit — clicking a queued message's
              // text opens it for editing in place.
              {...(isQueuedEdit
                ? {
                    role: 'button',
                    tabIndex: 0,
                    title: 'Edit',
                    onClick: () => setDraft(entry.content ?? ''),
                    onKeyDown: (e: React.KeyboardEvent) => {
                      if (e.key !== 'Enter' && e.key !== ' ') return;
                      e.preventDefault();
                      setDraft(entry.content ?? '');
                    },
                  }
                : {})}
            >
              {text.length > 0 ? (
                <MessageMarkdown
                  role={entry.role}
                  chatId={chatId}
                  content={renderedText}
                  streaming={entry.streaming === true}
                />
              ) : null}
              {unspoken !== undefined ? (
                <span className="msg-unspoken" data-testid="msg-unspoken">
                  {unspoken}
                </span>
              ) : null}
              {entry.streaming ? <span className="stream-caret" aria-hidden="true" /> : null}
            </div>
          </div>
          {entry.role === 'assistant' && !entry.streaming ? (
            <MeetingEditChips chatId={chatId} seq={entry.seq} messageAt={entry.messageAt} />
          ) : null}
          {/* spec/14 § Messages — Long user messages collapse (accordion).
              Icon-only, no label — the content itself (truncated or not) is
              the summary, unlike `ToolDisclosure`'s one-line stand-in text. */}
          {isLongUserMessage ? (
            <button
              type="button"
              className="msg-collapse-toggle"
              data-testid="msg-collapse-toggle"
              aria-expanded={expanded}
              aria-label={expanded ? 'collapse message' : 'expand message'}
              title={expanded ? 'Collapse message' : 'Expand message'}
              onClick={() => setExpanded((v) => !v)}
            >
              <ChevronDown size={14} aria-hidden="true" />
            </button>
          ) : null}
        </>
      ) : null}
      {editable && draft === null ? (
        <button
          type="button"
          className="msg-edit"
          data-testid="msg-edit"
          aria-label="edit this message"
          title="Edit"
          onClick={() => onEditTurn!(entry.seq, entry.content ?? '')}
        >
          <Pencil size={14} aria-hidden="true" />
        </button>
      ) : null}
      {/* spec/04 § Branching — this turn is a fork point: switch tracks. */}
      {tracks && tracks.total > 1 ? (
        <div className="track-switcher" data-testid="track-switcher">
          <button
            type="button"
            className="track-prev"
            data-testid="track-prev"
            aria-label="previous track"
            disabled={tracks.prevBranchId === null}
            onClick={() => tracks.prevBranchId && onSwitchTrack?.(tracks.prevBranchId)}
          >
            <ChevronLeft size={14} aria-hidden="true" />
          </button>
          <span className="track-count" data-testid="track-count">
            {tracks.index + 1}/{tracks.total}
          </span>
          <button
            type="button"
            className="track-next"
            data-testid="track-next"
            aria-label="next track"
            disabled={tracks.nextBranchId === null}
            onClick={() => tracks.nextBranchId && onSwitchTrack?.(tracks.nextBranchId)}
          >
            <ChevronRight size={14} aria-hidden="true" />
          </button>
        </div>
      ) : null}
      {/* spec/12 § A turn is owed until it settles — page the ATTEMPTS of this
          one turn. The SAME control as the track switcher above, deliberately:
          Tom asked for "< >", and a second, differently-shaped pager for the
          same gesture would be a new thing to learn. Arrows and a count, no
          explanatory copy (spec/14 § Branching). Only drawn when a superseded
          attempt has failed content to walk back to. */}
      {pagedAttempts ? (
        <div className="track-switcher" data-testid="attempt-switcher">
          <button
            type="button"
            className="track-prev"
            data-testid="attempt-prev"
            aria-label="previous attempt"
            disabled={attemptIdx === 0}
            onClick={() => setAttemptAt(Math.max(0, attemptIdx - 1))}
          >
            <ChevronLeft size={14} aria-hidden="true" />
          </button>
          <span className="track-count" data-testid="attempt-count">
            {attemptIdx + 1}/{pagedAttempts.length}
          </span>
          <button
            type="button"
            className="track-next"
            data-testid="attempt-next"
            aria-label="next attempt"
            disabled={attemptIdx === pagedAttempts.length - 1}
            onClick={() => setAttemptAt(Math.min(pagedAttempts.length - 1, attemptIdx + 1))}
          >
            <ChevronRight size={14} aria-hidden="true" />
          </button>
        </div>
      ) : null}
      {/* The failed content of the attempt the pager is parked on. Only a
          SUPERSEDED attempt has any — the settled one is what the transcript
          around this bubble already is. */}
      {shownAttempt?.error !== undefined ? (
        <div className="attempt-error" role="status" data-testid="attempt-error">
          <span className="attempt-error-body">{shownAttempt.error}</span>
          {shownAttempt.errorCode !== undefined ? (
            <code className="turn-error-code">{shownAttempt.errorCode}</code>
          ) : null}
        </div>
      ) : null}
      {/* A turn sent from this browser draws its files from the local copies
          (spec/15 § Composer → Attachments) — they are on screen before any
          upload lands. */}
      {entry.localAttachments && entry.localAttachments.length > 0 ? (
        <MessageAttachments
          chatId={chatId}
          attachments={entry.localAttachments}
          {...(entry.attachments ? { refs: entry.attachments } : {})}
        />
      ) : entry.attachments && entry.attachments.length > 0 ? (
        <MessageAttachments chatId={chatId} attachments={entry.attachments} />
      ) : null}
      {/* spec/04 ## Message queueing: a parked turn shows a chip saying when it
          goes in (Queued, titled with the event that releases
          it), a promote (↑) affordance that interrupts the running turn so
          the queue starts draining now (it does not reorder the queue), and a
          remove (×) that cancels it. The ↑ is always visible (spec/14 §
          Running-turn controls) — it is the queued message's most useful
          control and must not depend on discovering hover. It is the only
          thing on a queued message that interrupts: sending never does, and
          nothing interrupts on a timer (spec/04 § Message queueing). */}
      {entry.queued ? (
        <div
          className="queued-tools"
          data-testid="queued-tools"
          data-tone={chip.tone}
          role="group"
          aria-label={chip.text}
          title={chip.title}
        >
          {entry.localId && onPromote ? (
            <button
              type="button"
              className="queued-icon queued-promote"
              data-testid="queued-promote"
              aria-label={QUEUE_PROMOTE_LABEL}
              title={QUEUE_PROMOTE_LABEL}
              onClick={() => onPromote(entry.localId!)}
              onMouseEnter={() => onPromoteHover?.(entry.localId!)}
              onMouseLeave={() => onPromoteHover?.(null)}
              onFocus={() => onPromoteHover?.(entry.localId!)}
              onBlur={() => onPromoteHover?.(null)}
            >
              <ArrowUp size={16} aria-hidden="true" />
            </button>
          ) : null}
          {isQueuedEdit && draft === null ? (
            <button
              type="button"
              className="queued-icon queued-edit"
              data-testid="queued-edit"
              aria-label={QUEUE_EDIT_LABEL}
              title={QUEUE_EDIT_LABEL}
              onClick={() => setDraft(entry.content ?? '')}
            >
              <Pencil size={15} aria-hidden="true" />
            </button>
          ) : null}
          {entry.localId && onUnqueue ? (
            <button
              type="button"
              className="queued-icon queued-remove"
              data-testid="queued-remove"
              aria-label={QUEUE_REMOVE_LABEL}
              title={QUEUE_REMOVE_LABEL}
              onClick={() => onUnqueue(entry.localId!)}
            >
              <CloseIcon />
            </button>
          ) : null}
        </div>
      ) : null}
      {/* spec/12 § Guaranteed input delivery — a distinct delivery-status line
          for an OUTGOING turn we haven't yet observed take effect. Kept
          separate from the type-ahead queue-position chip above, and worded
          differently on purpose (spec/04 ## Message queueing): when the daemon
          is offline the input waits on reconnection, not on the running turn,
          so it never reads as a queue place; otherwise it is simply in-flight
          ("Sending…"). A failed delivery offers a tap-to-retry, never a silent
          forever-spinner. */}
      {/* spec/15 § Composer → Attachments — before it is sent, a turn with
          attachments says how its uploads are going: `Uploading 1/3`, or `Not
          uploaded` with Retry and × (discard). */}
      {entry.upload && entry.localId ? (
        entry.upload.failed ? (
          <div className="delivery-status failed" data-testid="upload-failed">
            <span data-testid="upload-status">Not uploaded</span>
            <button
              type="button"
              className="delivery-retry"
              data-testid="upload-retry"
              onClick={() => retryUpload(chatId, entry.localId!)}
            >
              Retry
            </button>
            <button
              type="button"
              className="upload-discard"
              data-testid="upload-discard"
              aria-label="discard message"
              title="Discard"
              onClick={() => discardUpload(chatId, entry.localId!)}
            >
              <CloseIcon />
            </button>
          </div>
        ) : (
          <div className="delivery-status" data-testid="upload-status" role="status">
            {`Uploading ${entry.upload.done}/${entry.upload.total}`}
          </div>
        )
      ) : entry.deliveryFailed ? (
        <div className="delivery-status failed" data-testid="delivery-failed">
          <span>Not delivered.</span>
          {entry.localId && onRetryDelivery ? (
            <button
              type="button"
              className="delivery-retry"
              data-testid="delivery-retry"
              onClick={() => onRetryDelivery(entry.localId!)}
            >
              Tap to retry
            </button>
          ) : null}
        </div>
      ) : entry.turnFailed ? (
        // spec/12 — this turn WAS delivered and ran, then failed generically
        // partway through. Same treatment as an undelivered message (not a
        // separate error line): the failure reads as "this message needs
        // resending", regardless of which hop actually broke.
        <TurnFailedStatus entry={entry} onRetryTurn={onRetryTurn} onContinueTurn={onContinueTurn} />
      ) : entry.deliveryPending && !entry.queued ? (
        <div
          className="delivery-status pending"
          data-testid="delivery-pending"
          data-waiting={hostOnline ? undefined : 'true'}
          aria-live="polite"
        >
          <span
            className="delivery-pending-icon"
            data-testid="delivery-pending-icon"
            data-icon="clock"
          >
            <Clock size={12} strokeWidth={2.5} aria-hidden />
          </span>
          {hostOnline ? 'Sending…' : WAITING_BUBBLE_TEXT}
        </div>
      ) : null}
      {/* spec/14 § Messages — the per-message meta strip: facts ABOUT the turn
          rather than of it, hidden until the message is hovered or focused, the
          same reveal `.msg-edit` uses (and permanently visible where there is
          no hover, so it exists on the phone). Tom: "subtle marker on hover
          below chat with the rest of the stuff like time".

          The time this turn actually arrived sits FIRST (left-hand side of the
          strip) when known — `entry.messageAt`, sourced from the daemon's own
          `chat.message.createdAt`, never the store's `at` (the moment the
          FRAME arrived at this client, which is "now" on every replay). Absent
          entirely when the daemon/transcript carried no real time: showing
          nothing beats inventing one. The retry marker follows it.

          The message's own tools (side thread, copy, retry) sit in the same
          strip, first, so they reveal together with the time instead of
          hanging in the gutter. Tom: "put these chat tools next to the rest of
          the hover state below the chat, in line".

          Host and model follow the time on agent messages only: they are the
          chat's current ones, which says nothing about a message Tom typed. */}
      {canSideThread ||
      canCopy ||
      canRead ||
      canRetry ||
      entry.messageAt !== undefined ||
      attemptCount > 1 ||
      entry.midTurn === true ? (
        <div className="msg-meta" data-testid="msg-meta">
          {canSideThread || canCopy || canRead || canRetry ? (
            <span className="msg-tools" data-testid="msg-tools">
              {canSideThread ? (
                <button
                  type="button"
                  className="msg-side-thread"
                  data-testid="msg-side-thread-trigger"
                  aria-label="Open side thread"
                  title="Open side thread"
                  onClick={() => openSideThreadDraft(chatId, entry.seq, text)}
                >
                  <GitFork size={14} aria-hidden="true" />
                </button>
              ) : null}
              {canCopy ? <MessageCopyButton text={text} /> : null}
              {canRead ? <MessageReadButton readKey={readKey} text={text} /> : null}
              {canRetry ? (
                <button
                  type="button"
                  className="msg-retry"
                  data-testid="msg-retry-trigger"
                  aria-label="Retry"
                  title="Retry"
                  onClick={() => onRetryTurn(entry)}
                >
                  <RotateCcw size={14} aria-hidden="true" />
                </button>
              ) : null}
            </span>
          ) : null}
          {entry.messageAt !== undefined ? (
            <span data-testid="msg-time">{formatMessageTime(entry.messageAt)}</span>
          ) : null}
          {entry.midTurn === true ? (
            <span data-testid="msg-meta-position">{midTurnPositionLabel(entry.midTurnStep)}</span>
          ) : null}
          {agentRanTurn && metaHost !== '' ? (
            <span data-testid="msg-meta-host">{metaHost}</span>
          ) : null}
          {agentRanTurn && metaModel ? <span data-testid="msg-meta-model">{metaModel}</span> : null}
          {attemptCount > 1 ? (
            <span data-testid="msg-meta-retries">{retriedLabel(attemptCount - 1)}</span>
          ) : null}
        </div>
      ) : null}
      {entry.systemContext && entry.systemContext.length > 0 ? (
        <SystemContextDisclosures items={entry.systemContext} />
      ) : null}
      {settledTurn ? (
        <ContextMenu
          anchor={sideThreadMenu.anchor}
          onClose={sideThreadMenu.close}
          label="Message actions"
          testId="msg-context-menu"
          items={[
            ...(canRetry
              ? [
                  {
                    id: 'retry',
                    label: 'Retry',
                    icon: <RotateCcw size={14} aria-hidden="true" />,
                    run: () => onRetryTurn(entry),
                  },
                ]
              : []),
            {
              id: 'copy',
              label: 'Copy',
              icon: <Copy size={14} aria-hidden="true" />,
              // The selection when there is one, else the message's markdown source
              // (same as the hover copy button). A failed write is logged, not hidden.
              run: () => {
                navigator.clipboard
                  .writeText(menuSelection || text)
                  .catch((err: unknown) => console.error('Copy failed', err));
              },
            },
            ...(canSideThread
              ? [
                  {
                    id: 'open-side-thread',
                    label: 'Open side thread',
                    icon: <GitFork size={14} aria-hidden="true" />,
                    run: () => openSideThreadDraft(chatId, entry.seq, text),
                  },
                ]
              : []),
            {
              id: 'quote',
              label: 'Quote',
              icon: <Quote size={14} aria-hidden="true" />,
              run: () => {
                const input = document.querySelector<HTMLTextAreaElement>(
                  '[data-testid="composer-input"]',
                );
                quoteSelectionIntoComposer(
                  chatId,
                  menuSelection || text,
                  input?.selectionStart ?? undefined,
                );
                requestAnimationFrame(() => input?.focus());
              },
            },
            {
              id: 'send-to-new-chat',
              label: 'Send to new chat',
              icon: <MessageSquarePlus size={14} aria-hidden="true" />,
              run: () => navigate(sendToNewChat(chatId, menuSelection || text)),
            },
          ]}
        />
      ) : null}
      {/* spec/14 § Side threads panel — "IN THE MAIN CHAT": a message with
          side threads carries a marker per thread. Clicking opens the panel
          on that tab. */}
      {sideBranchesHere.map((b) => (
        <SideThreadMarker key={b.branchId} chatId={chatId} branch={b} />
      ))}
      {entry.hookAdvise && entry.hookAdvise.length > 0 ? (
        <HookAdviseNote advise={entry.hookAdvise} />
      ) : null}
    </div>
  );
}
