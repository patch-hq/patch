// SignInApprovalPrompt — the signed-in half of "sign in from another device".
// A new device asks; this pops up on every signed-in surface. Allow reveals a
// six-digit code to type on the new device, Deny turns it away.

import type { JSX } from 'react';
import { useEffect, useState } from 'react';
import { signInPrompt } from '@patch/wire';
import { api, ApiError } from '../api/rest.js';
import { useSignInStore } from '@patch/client';
import { usePresenceStore } from '../stores/presenceStore.js';

export function SignInApprovalPrompt(): JSX.Element | null {
  const requests = useSignInStore((s) => s.requests);
  const surfaceId = usePresenceStore((s) => s.surfaceId);
  const [now, setNow] = useState(() => Date.now());
  const [shown, setShown] = useState<{ id: string; label: string; code: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // A live event names the request but not where it came from.
  const lacking = requests
    .filter((r) => r.context === undefined)
    .map((r) => r.id)
    .join(',');

  // What was asked while this surface was away: the live event is gone, the list is not.
  // Re-checks every 30s. A failed check is logged, not popped up: the connection
  // banner already says the server is unreachable, and the next check recovers.
  useEffect(() => {
    if (surfaceId === null) return;
    let cancelled = false;
    const check = (): void => {
      const since = useSignInStore.getState().seq;
      api
        .signInPending()
        .then((r) => {
          if (cancelled) return;
          useSignInStore.getState().replace(r.requests, since);
        })
        .catch((e: unknown) => {
          if (!cancelled)
            console.error(`Could not check for sign-in requests: ${(e as Error).message}`);
        });
    };
    check();
    const t = setInterval(check, 30_000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [surfaceId]);

  // Fetches once when one appears.
  useEffect(() => {
    if (surfaceId === null || lacking === '') return;
    let cancelled = false;
    const since = useSignInStore.getState().seq;
    api
      .signInPending()
      .then((r) => {
        if (cancelled) return;
        useSignInStore.getState().replace(r.requests, since);
      })
      .catch((e: unknown) => {
        if (!cancelled)
          console.error(
            `Could not load where the sign-in request came from: ${(e as Error).message}`,
          );
      });
    return () => {
      cancelled = true;
    };
  }, [surfaceId, lacking]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(t);
  }, []);

  const current = requests.find((r) => r.expiresAt > now);

  async function answer(id: string, allow: boolean): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      if (allow) {
        const r = await api.signInApprove(id);
        setShown({ id, label: r.label, code: r.code });
      } else {
        await api.signInDeny(id);
      }
      useSignInStore.getState().remove(id);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        // Gone for good (expired, or superseded by the device's newer request): drop it
        // and show whatever the server still has waiting.
        useSignInStore.getState().remove(id);
        const since = useSignInStore.getState().seq;
        api
          .signInPending()
          .then((r) => useSignInStore.getState().replace(r.requests, since))
          .catch((err: unknown) =>
            console.error(`Could not check for sign-in requests: ${(err as Error).message}`),
          );
      } else {
        setError((e as Error).message);
      }
    } finally {
      setBusy(false);
    }
  }

  // Withdraws an approval: the code stops working and the asking device is told it was denied.
  async function cancel(id: string): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await api.signInDeny(id);
      setShown(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (shown !== null) {
    return (
      <div
        className="signin-prompt"
        data-testid="signin-code"
        role="dialog"
        aria-label="sign-in code"
      >
        <p>
          Type this code on <strong>{shown.label}</strong>
        </p>
        <div className="signin-code" data-testid="signin-code-value">
          {shown.code}
        </div>
        {error !== null ? (
          <p className="signin-error" data-testid="signin-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="signin-buttons">
          <button
            type="button"
            className="quiet"
            data-testid="signin-cancel"
            disabled={busy}
            onClick={() => void cancel(shown.id)}
          >
            Cancel sign-in
          </button>
          <button type="button" data-testid="signin-done" onClick={() => setShown(null)}>
            Done
          </button>
        </div>
      </div>
    );
  }
  if (current === undefined && error === null) return null;
  const prompt =
    current === undefined ? undefined : signInPrompt(current.label, current.context, now);
  return (
    <div
      className={prompt?.warning === true ? 'signin-prompt warning' : 'signin-prompt'}
      data-testid="signin-prompt"
      role="dialog"
      aria-label="sign-in request"
    >
      {current !== undefined && prompt !== undefined ? (
        <>
          <p data-testid="signin-title">{prompt.title}</p>
          <p className="signin-detail" data-testid="signin-detail">
            {prompt.detail}
          </p>
          <div className="signin-buttons">
            <button
              type="button"
              className={prompt.warning ? undefined : 'quiet'}
              data-testid="signin-deny"
              disabled={busy}
              onClick={() => void answer(current.id, false)}
            >
              Deny
            </button>
            <button
              type="button"
              className={prompt.warning ? 'quiet' : undefined}
              data-testid="signin-allow"
              disabled={busy}
              onClick={() => void answer(current.id, true)}
            >
              Allow
            </button>
          </div>
        </>
      ) : null}
      {error !== null ? (
        <>
          <p className="signin-error" data-testid="signin-error" role="alert">
            {error}
          </p>
          <div className="signin-buttons">
            <button
              type="button"
              data-testid="signin-error-dismiss"
              onClick={() => {
                setError(null);
              }}
            >
              Dismiss
            </button>
          </div>
        </>
      ) : null}
    </div>
  );
}
