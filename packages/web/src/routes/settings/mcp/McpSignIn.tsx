// Signing in to a remote MCP server, and what the account holds for one.

import { problemText, usePreferencesStore, writeShared } from '@patch/client';
import type { JSX } from 'react';
import { useEffect, useRef, useState } from 'react';
import { mcpNeedsSignIn, type McpServerReading } from '@patch/wire';
import { api } from '../../../api/rest.js';

/** What the account holds for an address: a pasted token, or a sign-in. */
export function useCredentialOf(): (url: string) => 'token' | 'signin' | undefined {
  const secrets = usePreferencesStore((s) => s.shared?.secrets);
  return (url) =>
    (secrets?.mcpTokens ?? []).includes(url)
      ? 'token'
      : (secrets?.mcpOAuth ?? []).some((x) => x.url === url)
        ? 'signin'
        : undefined;
}

/** Whether a remote server's row offers Sign in: it is signed in already, or hosts were refused and nothing is held. */
export function offersSignIn(
  held: 'token' | 'signin' | undefined,
  reading: McpServerReading | undefined,
): boolean {
  return held === 'signin' || mcpNeedsSignIn(reading, held !== undefined);
}

/**
 * Signing in to a remote server by OAuth. The server runs it and holds the
 * tokens, so one sign-in serves every host that lists the same address.
 */
export function McpSignIn({ url }: { url: string }): JSX.Element {
  const held = usePreferencesStore((s) => s.shared?.secrets.mcpOAuth)?.find((x) => x.url === url);
  // `looks` counts polls so each one re-runs the effect, even for the same sign-in.
  const [waiting, setWaiting] = useState<{ id: string; looks: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  useEffect(() => {
    if (waiting === null) return;
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const res = await api.mcpOAuthStatus(waiting.id);
          if (!live.current) return;
          if (res.status === 'waiting') setWaiting({ id: waiting.id, looks: waiting.looks + 1 });
          else {
            if (res.status === 'failed') setError(res.message);
            setWaiting(null);
          }
        } catch (e) {
          if (!live.current) return;
          setError(problemText(e));
          setWaiting(null);
        }
      })();
    }, 2000);
    return () => clearTimeout(timer);
  }, [waiting]);

  async function start(): Promise<void> {
    setError(null);
    try {
      const started = await api.mcpOAuthStart(url);
      window.open(started.url, '_blank', 'noopener');
      setWaiting({ id: started.signInId, looks: 0 });
    } catch (e) {
      setError(problemText(e));
    }
  }

  return (
    <span className="set-inline" onClick={(e) => e.stopPropagation()}>
      {error ? (
        <span className="set-error" role="alert" data-testid="mcp-signin-error">
          {error}
        </span>
      ) : null}
      {held ? (
        <span
          className={held.error ? 'set-error' : 'set-sub'}
          data-testid="mcp-signin-state"
          title={held.error}
        >
          {held.error ? 'Sign-in needs renewing' : 'Signed in'}
        </span>
      ) : waiting !== null ? (
        <span className="set-sub" data-testid="mcp-signin-waiting">
          Waiting for the browser
        </span>
      ) : null}
      {held ? (
        <button
          type="button"
          className="btn btn-ghost"
          data-testid="mcp-signout"
          onClick={() => void writeShared('sign out', () => api.mcpOAuthSignOut(url))}
        >
          Sign out
        </button>
      ) : null}
      {!held || held.error ? (
        <button
          type="button"
          className="btn"
          data-testid="mcp-signin"
          disabled={waiting !== null}
          onClick={() => void start()}
        >
          {held ? 'Sign in again' : 'Sign in'}
        </button>
      ) : null}
    </span>
  );
}
