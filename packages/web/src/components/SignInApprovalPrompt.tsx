// SignInApprovalPrompt — the signed-in half of "sign in from another device"
// (spec/14 § Pairing screen). A new device asks; this opens on every signed-in
// surface as the app's own dialog: "<device> wants to sign in" with Deny and
// Allow, then the code in the same boxes the new device types into, then
// "<device> is signed in", which closes by itself. The flow is the shared one
// in `useSignInStore`; this only draws it.

import type { JSX } from 'react';
import { useEffect, useState } from 'react';
import { CircleCheck, X } from 'lucide-react';
import { signInPrompt } from '@patch/wire';
import {
  approvalView,
  requestsLackingContext,
  signInApi,
  usePresenceStore,
  useSignInStore,
} from '@patch/client';
import { CodeCells } from './CodeCells.js';
import { Modal } from './Modal.js';

/** How often the dialog re-reads the clock, so a request or code that runs out goes. */
const TICK_MS = 5000;
/** What was asked while this surface was away is re-read this often. */
const RECHECK_MS = 30_000;

export function SignInApprovalPrompt(): JSX.Element | null {
  const store = useSignInStore();
  const surfaceId = usePresenceStore((s) => s.surfaceId);
  const [now, setNow] = useState(() => Date.now());
  const lacking = requestsLackingContext(store.requests);

  // The live event is gone for a surface that was away; the list is not.
  useEffect(() => {
    if (surfaceId === null) return;
    void useSignInStore.getState().refresh(signInApi);
    const t = setInterval(() => void useSignInStore.getState().refresh(signInApi), RECHECK_MS);
    return () => clearInterval(t);
  }, [surfaceId]);

  // A live event names the request but not where it came from: fetch once when one appears.
  useEffect(() => {
    if (surfaceId === null || lacking === '') return;
    void useSignInStore.getState().refresh(signInApi);
  }, [surfaceId, lacking]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(t);
  }, []);

  const view = approvalView(store, now);
  if (view === null && store.error === null) return null;

  const close = (onClick: () => void): JSX.Element => (
    <button
      type="button"
      className="icon-btn si-x"
      aria-label="Cancel"
      data-testid="signin-cancel"
      disabled={store.busy}
      onClick={onClick}
    >
      <X size={20} aria-hidden="true" />
    </button>
  );

  if (store.error !== null) {
    return (
      <Modal
        testId="signin-prompt"
        label="Sign-in"
        className="modal-card si-modal"
        onClose={() => store.dismissError()}
      >
        <div className="si-head">
          <h2 className="modal-title warn" data-testid="signin-error" role="alert">
            {store.error}
          </h2>
          {close(() => store.dismissError())}
        </div>
      </Modal>
    );
  }

  if (view?.kind === 'signed-in') {
    return (
      <Modal
        testId="signin-done"
        label={`${view.label} is signed in`}
        className="modal-card si-modal done"
        onClose={null}
      >
        <div className="si-head">
          <CircleCheck className="tick" size={22} aria-hidden="true" />
          <h2 className="modal-title">{view.label} is signed in</h2>
        </div>
      </Modal>
    );
  }

  if (view?.kind === 'code') {
    const title = `Code for ${view.shown.label}`;
    return (
      <Modal
        testId="signin-code"
        label={title}
        className="modal-card si-modal"
        onClose={() => void store.cancel(signInApi)}
      >
        <div className="si-head">
          <h2 className="modal-title">{title}</h2>
          {close(() => void store.cancel(signInApi))}
        </div>
        <CodeCells value={view.shown.code} testId="signin-code-value" label={title} />
      </Modal>
    );
  }

  if (view?.kind !== 'request') return null;
  const { request } = view;
  const prompt = signInPrompt(request.label, request.context);
  const deny = (
    <button
      type="button"
      className={prompt.warning ? 'btn btn-lg btn-danger' : 'btn btn-lg'}
      data-testid="signin-deny"
      autoFocus={prompt.warning}
      disabled={store.busy}
      onClick={() => void store.deny(signInApi, request.id)}
    >
      Deny
    </button>
  );
  const allow = (
    <button
      type="button"
      className={prompt.warning ? 'btn btn-lg' : 'btn btn-lg btn-primary'}
      data-testid="signin-allow"
      autoFocus={!prompt.warning}
      disabled={store.busy}
      onClick={() => void store.allow(signInApi, request)}
    >
      Allow
    </button>
  );
  return (
    <Modal
      testId="signin-prompt"
      label={prompt.title}
      className="modal-card si-modal"
      onClose={null}
    >
      <div className="si-head">
        <h2
          className={prompt.warning ? 'modal-title warn' : 'modal-title'}
          data-testid="signin-title"
        >
          {prompt.title}
        </h2>
      </div>
      <div className="modal-actions">
        {prompt.warning ? allow : deny}
        {prompt.warning ? deny : allow}
      </div>
    </Modal>
  );
}
