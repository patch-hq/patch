// PadPane — a Pad open in a pane (spec/14 § Pads). The editor (View/Edit,
// Select/Note/Draw, Desktop/Phone, the screen list, the numbered changes and
// Send) is the Pad's own page, served by the server from a signed URL and shown
// in a frame: it reaches into the design's document to edit it, which has to be
// same-origin. The pane around it is Patch's: the Pad's name, the app and chat
// it belongs to, a way back to that chat, and delete.
//
// The editor tells this pane what it holds (`pad:state`) so the Pads list and
// the sidebar count follow edits at once instead of waiting for their poll.

import { useEffect, useRef, useState } from 'react';
import type { JSX } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MessageSquare, Share2, Trash2 } from 'lucide-react';
import { api } from '../api/rest.js';
import { useChatStore } from '../stores/chatStore.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { deriveChatTitle } from '../lib/chatTitle.js';
import {
  bindPadFrame,
  deliverWaitingPadWords,
  padDictation,
  setPadFrameInView,
  setPadNoteInView,
  type PadDictationAction,
} from '../lib/padDictation.js';
import { forwardFrameKey } from '../lib/padFrameKeys.js';
import { InlineEditText } from './InlineEditText.js';
import { PadBadge } from './PadsPage.js';
import { usePadsStore } from '../stores/padsStore.js';
import { errorCopy } from '@patch/wire';
import { registerPadMic } from '../lib/padMic.js';

export function PadPane({ padId }: { padId: string }): JSX.Element {
  const qc = useQueryClient();
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const pushError = useUiStore((s) => s.pushError);
  const { data: pad, error } = useQuery({
    queryKey: ['pad', padId],
    queryFn: () => api.getPad(padId),
    refetchInterval: 5000,
  });
  const chatName = useChatStore((s) =>
    pad
      ? s.chats[pad.chatId]?.name === undefined
        ? pad.chatId
        : deriveChatTitle(s.chats[pad.chatId]?.name ?? null)
      : '',
  );

  useEffect(() => {
    function onMessage(e: MessageEvent): void {
      if (e.source !== frameRef.current?.contentWindow) return;
      const d = e.data as { type?: string; id?: string };
      if (d?.type !== 'pad:state' || d.id !== padId) return;
      void qc.invalidateQueries({ queryKey: ['pad', padId] });
      void usePadsStore.getState().refresh();
    }
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [padId, qc]);

  // Dictation for the note boxes in the frame (public/editor.js addMic). The
  // frame asks; lib/padDictation records, transcribes and answers with the
  // words — or the error, never a silent nothing. The recording is not owned by
  // this pane: leaving the page must not lose what was said (spec/07).
  const padName = pad?.name;
  const padChatId = pad?.chatId;
  const dictationLabel = padName ?? padId;
  useEffect(() => {
    const post = (m: unknown) => frameRef.current?.contentWindow?.postMessage(m, '*');
    const unbind = bindPadFrame(padId, post);
    function onMessage(e: MessageEvent): void {
      if (e.source !== frameRef.current?.contentWindow) return;
      const d = e.data as {
        type?: string;
        action?: PadDictationAction;
        phase?: 'down' | 'up';
        code?: string;
        key?: string;
        note?: boolean;
        visible?: boolean;
        meta?: boolean;
        ctrl?: boolean;
        alt?: boolean;
        shift?: boolean;
      };
      if (d?.type === 'pad:dictate-visible') {
        setPadNoteInView(padId, d.visible === true);
        return;
      }
      if (d?.type === 'pad:state') {
        const chord = useUiStore.getState().dictateChord;
        post({ type: 'pad:chord', alt: chord.alt, shift: chord.shift, code: chord.code });
        deliverWaitingPadWords(padId);
        return;
      }
      if (d?.type === 'pad:dictate' && d.action) {
        if (padChatId === undefined) {
          pushError(errorCopy.failed('dictation'), { detail: 'the Pad has not loaded yet' });
          post({ type: 'pad:dictation', status: 'error', message: 'the Pad has not loaded yet' });
          return;
        }
        padDictation(padId, padChatId, dictationLabel, d.action);
        return;
      }
      if (d?.type === 'pad:key') forwardFrameKey(d, post);
    }
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      unbind();
    };
  }, [padId, padChatId, dictationLabel, pushError]);

  // The frame scrolled out of sight is as good as gone for a dictation: the
  // pop-up shows (spec/14 § Dictation pop-up).
  const hasFrame = pad !== undefined && !pad.screensError;
  useEffect(() => {
    const frame = frameRef.current;
    if (!hasFrame || !frame) return;
    const io = new IntersectionObserver((entries) => {
      const last = entries[entries.length - 1];
      if (last) setPadFrameInView(padId, last.isIntersecting);
    });
    io.observe(frame);
    return () => {
      io.disconnect();
      setPadFrameInView(padId, true);
    };
  }, [padId, hasFrame]);

  // The dictate chord (AppShell) asks the frame to toggle the mic on its open
  // note box; the frame answers whether there was one.
  useEffect(() => {
    return registerPadMic(padId, {
      hasFocus: () => document.activeElement === frameRef.current,
      toggle: () =>
        new Promise((resolve, reject) => {
          const win = frameRef.current?.contentWindow;
          if (!win) {
            reject(new Error('Pad is not loaded'));
            return;
          }
          const timer = window.setTimeout(() => {
            window.removeEventListener('message', onReply);
            reject(new Error('Pad did not answer the dictate shortcut'));
          }, 2000);
          function onReply(e: MessageEvent): void {
            const d = e.data as { type?: string; result?: 'started' | 'stopped' | 'no-box' };
            if (e.source !== win || d?.type !== 'pad:dictate-chord-result' || !d.result) return;
            window.clearTimeout(timer);
            window.removeEventListener('message', onReply);
            resolve(d.result);
          }
          window.addEventListener('message', onReply);
          win.postMessage({ type: 'pad:dictate-chord' }, '*');
        }),
    });
  }, [padId]);

  const [sharing, setSharing] = useState(false);
  const share = useMutation({
    mutationFn: (body: { share: 'private' | 'link' | 'public'; rotate?: boolean }) =>
      api.patchPad(padId, body),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['pad', padId] }),
    onError: (e) => pushError(errorCopy.failed('share'), { detail: (e as Error).message }),
  });

  async function copyLink(path: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(new URL(path, window.location.origin).href);
    } catch (e) {
      pushError(errorCopy.failed('copy'), { detail: (e as Error).message });
    }
  }

  const rename = useMutation({
    mutationFn: (name: string) => api.patchPad(padId, { name }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['pad', padId] });
      void usePadsStore.getState().refresh();
    },
    onError: (e) => pushError(errorCopy.failed('rename'), { detail: (e as Error).message }),
  });

  async function remove(): Promise<void> {
    const ok = await useUiStore.getState().confirm({
      title: 'Delete this Pad?',
      message: 'Its screens and any changes not yet sent are removed.',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deletePad(padId);
    } catch (e) {
      pushError(errorCopy.failed('delete'), { detail: (e as Error).message });
      return;
    }
    const layout = useLayoutStore.getState();
    const found = layout.findTab({ kind: 'page', page: 'pad', padId });
    if (found) layout.closeTab(found.pane.id, found.tab.id);
    void usePadsStore.getState().refresh();
  }

  if (error) {
    return (
      <div className="route-error" data-testid="pad-error">
        Failed to load this pad: {(error as Error).message}
      </div>
    );
  }
  if (!pad) return <main className="pad-pane" data-testid="pad-pane" />;

  return (
    <main className="pad-pane" data-testid="pad-pane">
      <header className="pad-pane-head">
        <div className="pad-pane-title">
          <h1 className="display">
            <InlineEditText
              value={pad.name}
              onCommit={(name) => rename.mutate(name)}
              className="pad-pane-name"
              editLabel="Rename pad"
              testId="pad-name"
            />
          </h1>
          <div className="pad-pane-sub">
            {pad.app ? <span>{pad.app}</span> : null}
            <span>{chatName}</span>
            <PadBadge pad={pad} />
          </div>
        </div>
        <div className="pad-pane-actions">
          <button
            type="button"
            className="head-action"
            data-testid="pad-open-chat"
            aria-label="Open chat"
            title="Open chat"
            onClick={() => useLayoutStore.getState().showChat(pad.chatId)}
          >
            <MessageSquare size={16} aria-hidden />
          </button>
          <button
            type="button"
            className="head-action"
            data-testid="pad-share"
            aria-label="Share pad"
            aria-expanded={sharing}
            title="Share"
            onClick={() => setSharing((v) => !v)}
          >
            <Share2 size={16} aria-hidden />
          </button>
          <button
            type="button"
            className="head-action"
            data-testid="pad-delete"
            aria-label="Delete pad"
            title="Delete"
            onClick={() => void remove()}
          >
            <Trash2 size={16} aria-hidden />
          </button>
        </div>
      </header>
      {sharing ? (
        <div className="pad-share" data-testid="pad-share-panel">
          <label className="pad-share-label">
            Who can view
            <select
              className="jobs-control"
              data-testid="pad-share-mode"
              value={pad.share?.mode ?? 'private'}
              disabled={share.isPending}
              onChange={(e) =>
                share.mutate({ share: e.target.value as 'private' | 'link' | 'public' })
              }
            >
              <option value="private">Only me</option>
              <option value="link">Anyone with the link</option>
              <option value="public">Public</option>
            </select>
          </label>
          {pad.share ? (
            <>
              <input
                className="jobs-search pad-share-url"
                readOnly
                aria-label="Share link"
                data-testid="pad-share-url"
                value={new URL(pad.share.url, window.location.origin).href}
                onFocus={(e) => e.currentTarget.select()}
              />
              <button
                type="button"
                className="secondary-btn"
                data-testid="pad-share-copy"
                onClick={() => void copyLink(pad.share!.url)}
              >
                Copy
              </button>
              {pad.share.mode === 'link' ? (
                <button
                  type="button"
                  className="secondary-btn"
                  data-testid="pad-share-rotate"
                  disabled={share.isPending}
                  onClick={() => share.mutate({ share: 'link', rotate: true })}
                >
                  New link
                </button>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}
      {pad.screensError ? (
        <div className="route-error" data-testid="pad-screens-error">
          This pad's screens could not be read: {pad.screensError}
        </div>
      ) : (
        <iframe
          ref={frameRef}
          className="pad-frame"
          data-testid="pad-frame"
          aria-label={pad.name}
          src={pad.frameUrl}
        />
      )}
    </main>
  );
}
