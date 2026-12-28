// What script in a frame asks to put to the chat, on Patch's own control outside the frame
// (spec/14 § Artifacts — Page actions, § MCP Apps). Nothing is sent until the user presses Send.

import type { JSX, RefObject } from 'react';
import { useEffect } from 'react';
import { errorCopy } from '@patch/wire';
import { pageAskIn, usePageAsks, type AskGateControls } from '@patch/client';
import { useUiStore } from '../stores/uiStore.js';

export function PageAsk({
  from,
  asks,
  ready,
  send,
  discard,
}: Omit<AskGateControls, 'ask'> & { from?: string }): JSX.Element | null {
  if (asks.length === 0) return null;
  return (
    <div className="page-ask" data-testid="page-ask" role="group" aria-label="Send">
      <div className="page-ask-text" data-testid="page-ask-text">
        {from === undefined ? null : <div className="page-ask-from">{from}</div>}
        {asks.map((a) => (
          <div key={a.id}>{a.text}</div>
        ))}
      </div>
      <button type="button" className="btn btn-sm" onClick={discard}>
        Discard
      </button>
      <button type="button" className="btn btn-sm btn-primary" disabled={!ready} onClick={send}>
        Send
      </button>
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
  const { ask, ...shown } = usePageAsks(address, (e) =>
    useUiStore.getState().pushError(errorCopy.failed('send'), { detail: e }),
  );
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
  return <PageAsk {...shown} />;
}
