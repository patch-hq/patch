// What script in a frame puts to the chat, on Patch's own control outside the frame (spec/14
// § Artifacts — Page actions, § MCP Apps): the bar that asks, where nothing happens until the user
// presses its button, and the quiet line over a page that sends by itself.

import type { JSX, RefObject } from 'react';
import { useEffect, useRef, useState } from 'react';
import { errorCopy } from '@patch/wire';
import {
  ASK_WHY,
  pageAskIn,
  sendsLine,
  usePageAsks,
  wordsOf,
  type AskGateControls,
} from '@patch/client';
import { watchEndShown } from '../lib/endShown.js';
import { useUiStore } from '../stores/uiStore.js';

export function PageAsk({
  from,
  action = 'Send',
  asks,
  ready,
  why,
  canAlways,
  reachedEnd,
  send,
  discard,
  always,
}: Omit<AskGateControls, 'ask'> & { from?: string; action?: string }): JSX.Element | null {
  const text = useRef<HTMLDivElement>(null);
  useEffect(
    () => (text.current ? watchEndShown(text.current, reachedEnd) : undefined),
    [asks, reachedEnd],
  );
  if (asks.length === 0) return null;
  // An app is always someone else's, so only a page says whose it is.
  const head = from ?? (why === null ? null : ASK_WHY[why]);
  return (
    <div className="page-ask" data-testid="page-ask" role="group" aria-label={action}>
      <div ref={text} className="page-ask-text" data-testid="page-ask-text">
        {head === null ? null : <div className="page-ask-from">{head}</div>}
        {wordsOf(asks).map((line, i) => (
          <div key={i}>{line}</div>
        ))}
      </div>
      <button type="button" className="btn btn-sm" onClick={discard}>
        Discard
      </button>
      {canAlways ? (
        <button type="button" className="btn btn-sm" disabled={!ready} onClick={always}>
          Always send
        </button>
      ) : null}
      <button type="button" className="btn btn-sm btn-primary" disabled={!ready} onClick={send}>
        {action}
      </button>
    </div>
  );
}

/** The one line over a page that sends by itself: a press shows what went, and how to stop it. */
export function PageSends(shown: AskGateControls): JSX.Element | null {
  const [open, setOpen] = useState(false);
  const line = sendsLine(shown);
  if (line === null) return null;
  const { waiting, sent, stop } = shown;
  return (
    <div className="page-sends" data-testid="page-sends">
      <div role="status">
        <button
          type="button"
          className="page-sends-line"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          {line}
        </button>
      </div>
      {open ? (
        <div className="page-sends-more">
          <div className="page-ask-text" data-testid="page-sends-text">
            {wordsOf(waiting.length > 0 ? waiting : sent).map((text, i) => (
              <div key={i}>{text}</div>
            ))}
          </div>
          <button type="button" className="btn btn-sm" onClick={stop}>
            Ask first
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function ArtifactAsk({
  address,
  frameRef,
}: {
  /** The artifact's address, as its card has it. */
  address: string;
  frameRef: RefObject<HTMLIFrameElement | null>;
}): JSX.Element {
  const gate = usePageAsks(address, (e) =>
    useUiStore.getState().pushError(errorCopy.failed('send'), { detail: e }),
  );
  const { ask, flush } = gate;
  // A tab that is closed or put away may never come back to send what waits.
  useEffect(() => {
    const onHidden = (): void => {
      if (document.visibilityState === 'hidden') flush();
    };
    document.addEventListener('visibilitychange', onHidden);
    return () => document.removeEventListener('visibilitychange', onHidden);
  }, [flush]);
  useEffect(() => {
    const onMessage = (e: MessageEvent): void => {
      const from = frameRef.current?.contentWindow;
      if (!from || e.source !== from) return;
      const asked = pageAskIn(e.data, (answer) => from.postMessage(answer, '*'));
      if (asked) ask(asked);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [frameRef, ask]);
  return (
    <>
      <PageAsk {...gate} />
      <PageSends {...gate} />
    </>
  );
}
