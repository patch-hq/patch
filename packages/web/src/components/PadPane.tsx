// PadPane — a Pad open in a pane (spec/14 § Pads). The editor (View/Edit,
// Select/Note/Draw, Desktop/Phone, the screen list, the numbered changes and
// Send) is the Pad's own page, served by the server at an address that carries a
// link and shown in a frame. The pane around it is Patch's: the Pad's name, the app and chat
// it belongs to, a way back to that chat, and delete.
//
// The editor tells this pane what it holds (`pad:state`) so the Pads list and
// the sidebar count follow edits at once instead of waiting for their poll.

import { hasOpenedPad, markPadOpened } from '../lib/openedPads.js';
import { NotSentChanges } from '../chat/timeline/DeliveryStatus.js';
import { useEffect, useRef, useState } from 'react';
import type { JSX } from 'react';
import { useMutation } from '@tanstack/react-query';
import { MessageSquare, Share2, Trash2 } from 'lucide-react';
import { api } from '../api/rest.js';
import {
  answerPadEditor,
  submitChange,
  useChatStore,
  useLinkDown,
  usePadFrameUrl,
} from '@patch/client';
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
import { openRef } from '../lib/open.js';
import { refreshPads, usePad } from '../lib/pads.js';
import { errorCopy } from '@patch/wire';
import { registerPadMic } from '../lib/padMic.js';
import { serverOrigin, serverUrl } from '../lib/serverOrigin.js';
import { Select } from './Select.js';

export function PadPane({ padId }: { padId: string }): JSX.Element {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const pushError = useUiStore((s) => s.pushError);
  const { pad, error, refresh: refreshPad } = usePad(padId, 5000);
  const { frameUrl, relink } = usePadFrameUrl(padId, pad?.frameUrl);
  const linkDown = useLinkDown();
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
      if (d?.id !== padId) return;
      if (d.type === 'pad:relink') {
        relink();
        void refreshPad();
      }
      if (d.type !== 'pad:state') return;
      void refreshPad();
      void refreshPads();
    }
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [padId, refreshPad, relink]);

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
      void answerPadEditor(padId, e.data, api.sendPad)?.then(post);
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
    onSuccess: () => void refreshPad(),
    onError: (e) => pushError(errorCopy.failed('share'), { detail: e as Error }),
  });

  async function copyLink(path: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(new URL(path, serverOrigin()).href);
    } catch (e) {
      pushError(errorCopy.failed('copy'), { detail: e as Error });
    }
  }

  const rename = (name: string): void => void submitChange('pad.patch', { id: padId, name });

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
      pushError(errorCopy.failed('delete'), { detail: e as Error });
      return;
    }
    useLayoutStore.getState().closeWhere((ref) => ref.kind === 'pad' && ref.padId === padId);
    void refreshPads();
  }

  if (pad === undefined && linkDown) {
    return (
      <div className="route-error" data-testid="pad-opens-online">
        Opens when you're back online
      </div>
    );
  }
  if (pad === undefined && error !== null) {
    return (
      <div className="route-error" data-testid="pad-error">
        Failed to load this pad: {error}
      </div>
    );
  }
  if (!pad) return <main className="pad-pane" data-testid="pad-pane" />;

  return (
    <main className="pad-pane" data-testid="pad-pane">
      <NotSentChanges lane={padId} />
      <header className="pad-pane-head">
        <div className="pad-pane-title">
          <h1 className="display">
            <InlineEditText
              value={pad.name}
              onCommit={rename}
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
            onClick={() => openRef({ kind: 'chat', chatId: pad.chatId }, 'open')}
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
            <Select
              className="jobs-control"
              data-testid="pad-share-mode"
              value={pad.share?.mode ?? 'private'}
              disabled={share.isPending || linkDown}
              onChange={(e) =>
                share.mutate({ share: e.target.value as 'private' | 'link' | 'public' })
              }
            >
              <option value="private">Only me</option>
              <option value="link">Anyone with the link</option>
              <option value="public">Public</option>
            </Select>
          </label>
          {pad.share ? (
            <>
              <input
                className="jobs-search pad-share-url"
                readOnly
                aria-label="Share link"
                data-testid="pad-share-url"
                value={new URL(pad.share.url, serverOrigin()).href}
                onFocus={(e) => e.currentTarget.select()}
              />
              <button
                type="button"
                className="btn btn-lg"
                data-testid="pad-share-copy"
                onClick={() => void copyLink(pad.share!.url)}
              >
                Copy
              </button>
              {pad.share.mode === 'link' ? (
                <button
                  type="button"
                  className="btn btn-lg"
                  data-testid="pad-share-rotate"
                  disabled={share.isPending || linkDown}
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
      ) : linkDown && !hasOpenedPad(padId) ? (
        <div className="route-error" data-testid="pad-opens-online">
          Opens when you're back online
        </div>
      ) : (
        <iframe
          ref={frameRef}
          className="pad-frame"
          data-testid="pad-frame"
          aria-label={pad.name}
          src={serverUrl(frameUrl ?? pad.frameUrl)}
          onLoad={() => {
            if (!linkDown) markPadOpened(padId);
          }}
        />
      )}
    </main>
  );
}
