// What a page's script asks to put to its agent, on Patch's own control outside the frame
// (spec/14 § Artifacts — Page actions). Nothing is sent until the user presses Send.

import type { JSX, RefObject } from 'react';
import { useEffect } from 'react';
import { errorCopy } from '@patch/wire';
import { usePageActions } from '@patch/client';
import { useUiStore } from '../stores/uiStore.js';

export function PageActionAsk({
  address,
  frameRef,
}: {
  /** The artifact's address, as its card has it. */
  address: string;
  frameRef: RefObject<HTMLIFrameElement | null>;
}): JSX.Element | null {
  const { actions, ready, receive, send, discard } = usePageActions(address, {
    reply: (answer) => frameRef.current?.contentWindow?.postMessage(answer, '*'),
    failed: (e) => useUiStore.getState().pushError(errorCopy.failed('send'), { detail: e }),
  });
  useEffect(() => {
    const onMessage = (e: MessageEvent): void => {
      const from = frameRef.current?.contentWindow;
      if (from && e.source === from) receive(e.data);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [frameRef, receive]);
  if (actions.length === 0) return null;
  return (
    <div className="page-ask" data-testid="page-ask" role="group" aria-label="Send">
      <div className="page-ask-text" data-testid="page-ask-text">
        {actions.map((a) => (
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
