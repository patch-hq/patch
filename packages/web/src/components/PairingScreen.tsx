// PairingScreen — shown when no credential is stored (spec/14 § Pairing
// screen). Every step is a title and one kind of content, and the title says
// where things stand: why this device was signed out, what to do on the other
// device, or what went wrong.
//
// The web surface signs in by APPROVAL from a device that is already signed in
// (spec/10 § Sign-in by approval): "Approve from another device" asks
// (`POST /api/auth/signin/request`), every signed-in surface pops up Allow /
// Deny, and once Allow is pressed this screen asks for the six-digit code that
// device shows and signs in on the sixth digit.
//
// The very first sign-in has no other device to ask, so a credential token (a
// JWT from `patch-server credential`) can still be pasted; it signs in as soon as
// a well-formed one is in the box.

import type { ClipboardEvent, JSX } from 'react';
import { useEffect, useRef, useState } from 'react';
import { ChevronRight, X } from 'lucide-react';
import { signedOutTitle } from '@patch/wire';
import { api, ApiError } from '../api/rest.js';
import { deviceLabel } from '../lib/deviceLabel.js';
import { isWellFormedCredential } from '../lib/credential.js';
import { pairCredential } from '../lib/accountData.js';
import { isSubmitChord } from '../lib/submitChord.js';
import { CODE_LENGTH, CodeCells } from './CodeCells.js';

type Step =
  | { kind: 'choose'; title: string }
  | { kind: 'asking' }
  | { kind: 'waiting'; id: string; secret: string }
  | { kind: 'code'; id: string; secret: string; wrong: boolean; error?: string }
  | { kind: 'token'; title: string };

const POLL_MS = 2000;
/** Polls in a row that may fail before the screen says Patch can't be reached. */
const POLL_FAILURES_SHOWN = 3;

function errorOf(e: unknown): string | undefined {
  return e instanceof ApiError && typeof e.body === 'object' && e.body !== null
    ? (e.body as { error?: string }).error
    : undefined;
}

export function PairingScreen({
  onPaired,
  rejectedReason,
}: {
  onPaired(): void;
  /**
   * Set when the server REJECTED the credential this surface was holding, as
   * opposed to there never having been one: the first title says why.
   */
  rejectedReason?: string;
}): JSX.Element {
  const first =
    (rejectedReason !== undefined ? signedOutTitle(rejectedReason, 'device') : null) ?? 'Sign in';
  const [step, setStep] = useState<Step>({ kind: 'choose', title: first });
  const [code, setCode] = useState('');
  const [jwt, setJwt] = useState('');
  const [redeeming, setRedeeming] = useState(false);
  const asking = useRef(false);
  /** The token being checked; an answer for any other is stale. */
  const checkingToken = useRef<string | null>(null);

  const choose = (title: string): void => setStep({ kind: 'choose', title });

  // Ask only on the person's click, never on load: every signed-in device gets a
  // prompt, so a bot or stray tab must not be able to trigger one.
  function ask(): void {
    if (asking.current) return;
    asking.current = true;
    setStep({ kind: 'asking' });
    setCode('');
    api
      .signInRequest(deviceLabel())
      .then((r) => setStep({ kind: 'waiting', id: r.id, secret: r.secret }))
      .catch((e: unknown) => {
        if (e instanceof ApiError && e.status === 400) {
          // No account yet, so no device to ask: the very first sign-in uses a token.
          setStep({ kind: 'token', title: 'Paste a token' });
          return;
        }
        console.error(`Could not ask your other devices: ${(e as Error).message}`);
        choose('Couldn’t reach Patch');
      })
      .finally(() => {
        asking.current = false;
      });
  }

  // Follow the request: Allow moves on to the code, Deny or the time running out
  // comes back with the title saying so.
  const followId = step.kind === 'waiting' || step.kind === 'code' ? step.id : null;
  const followSecret = step.kind === 'waiting' || step.kind === 'code' ? step.secret : null;
  useEffect(() => {
    if (followId === null || followSecret === null) return;
    let failures = 0;
    const t = setInterval(() => {
      api
        .signInState(followId, followSecret)
        .then((r) => {
          failures = 0;
          if (r.state === 'approved') {
            setStep((s) =>
              s.kind === 'waiting' && s.id === followId
                ? { kind: 'code', id: s.id, secret: s.secret, wrong: false }
                : s,
            );
          } else if (r.state === 'denied') choose('Sign-in denied');
          else if (r.state === 'expired') choose('Request timed out');
        })
        .catch((e: unknown) => {
          if (e instanceof ApiError && e.status === 404) {
            choose('Request timed out');
            return;
          }
          // One dropped poll is not the end of a request that is still live.
          failures += 1;
          console.error(`Could not check the sign-in request: ${(e as Error).message}`);
          if (failures >= POLL_FAILURES_SHOWN) choose('Couldn’t reach Patch');
        });
    }, POLL_MS);
    return () => clearInterval(t);
  }, [followId, followSecret]);

  async function redeem(id: string, secret: string, typed: string): Promise<void> {
    setRedeeming(true);
    try {
      const r = await api.signInRedeem(id, secret, typed);
      await pairCredential(r.credential);
      onPaired();
    } catch (e) {
      const reason = errorOf(e);
      if (reason === 'wrong_code') {
        setStep({ kind: 'code', id, secret, wrong: true });
      } else if (reason === 'locked' || reason === 'denied') {
        choose('Too many wrong codes');
      } else if (reason === 'expired' || reason === 'unknown') {
        choose('Request timed out');
      } else {
        // The request may still be live: stay on the code so typing it again retries.
        console.error(`Could not sign in: ${(e as Error).message}`);
        setCode('');
        setStep({ kind: 'code', id, secret, wrong: false, error: 'Couldn’t reach Patch' });
      }
    } finally {
      setRedeeming(false);
    }
  }

  function typeCode(value: string): void {
    if (step.kind !== 'code') return;
    setCode(value);
    if ((step.wrong || step.error !== undefined) && value.length < CODE_LENGTH) {
      setStep({ kind: 'code', id: step.id, secret: step.secret, wrong: false });
    }
    if (value.length === CODE_LENGTH) void redeem(step.id, step.secret, value);
  }

  /**
   * A well-formed token in the box signs in at once, once the server accepts it: one it
   * refuses (another server's, or revoked) would otherwise be stored and leave the app
   * unable to load anything.
   */
  function tokenTyped(value: string): void {
    setJwt(value);
    const v = value.trim();
    if (!isWellFormedCredential(v)) return;
    checkingToken.current = v;
    api
      .credentialStatus(v)
      .then(async (status) => {
        if (checkingToken.current !== v) return;
        if (status === 200) {
          await pairCredential(v);
          onPaired();
        } else if (status === 401) {
          setStep({ kind: 'token', title: 'Token not recognised' });
        } else {
          console.error(`Could not check the token: HTTP ${status}`);
          setStep({ kind: 'token', title: 'Couldn’t reach Patch' });
        }
      })
      .catch((e: unknown) => {
        if (checkingToken.current !== v) return;
        console.error(`Could not check the token: ${(e as Error).message}`);
        setStep({ kind: 'token', title: 'Couldn’t reach Patch' });
      });
  }

  /** A finished value (pasted, or ⌘↵) that is not a token is named as not one. */
  function tokenFinished(value: string): void {
    const v = value.trim();
    if (v.length > 0 && !isWellFormedCredential(v)) {
      setStep({ kind: 'token', title: 'Not a credential token' });
    }
  }

  const close =
    step.kind === 'waiting' || step.kind === 'code' || step.kind === 'token' ? (
      <button
        type="button"
        className="icon-btn si-x"
        aria-label="Cancel"
        data-testid="signin-cancel"
        onClick={() => {
          checkingToken.current = null;
          if (step.kind === 'waiting' || step.kind === 'code') {
            // Tell the server, so the prompt or code on the other device closes too.
            api.signInCancel(step.id, step.secret).catch((e: unknown) => {
              console.error(`Could not cancel the sign-in request: ${(e as Error).message}`);
            });
          }
          setJwt('');
          choose(first);
        }}
      >
        <X size={20} aria-hidden="true" />
      </button>
    ) : null;

  const title =
    step.kind === 'choose' || step.kind === 'token'
      ? step.title
      : step.kind === 'code'
        ? step.error !== undefined
          ? step.error
          : step.wrong
            ? 'Wrong code'
            : 'Enter the code'
        : 'Tap Allow on another device';

  return (
    <main className="pairing-screen" data-testid="pairing-screen" data-step={step.kind}>
      <div className="pairing-window-drag" data-testid="pairing-window-drag" aria-hidden="true" />
      <div className="si-col">
        <div className="si-head">
          <h1 data-testid="pairing-title">
            {/* "sign-in" never breaks at its hyphen. */}
            {title.replace(/-/g, '\u2011')}
          </h1>
          <div className="si-tools">
            {step.kind === 'waiting' || step.kind === 'asking' ? (
              <span className="machine-spin" aria-label="Waiting" />
            ) : null}
            {close}
          </div>
        </div>
        {step.kind === 'choose' ? (
          <div className="si-rows">
            <button type="button" className="si-row" data-testid="signin-ask" onClick={ask}>
              Approve from another device
              <ChevronRight size={18} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="si-row"
              data-testid="signin-token"
              onClick={() => setStep({ kind: 'token', title: 'Paste a token' })}
            >
              Paste a token
              <ChevronRight size={18} aria-hidden="true" />
            </button>
          </div>
        ) : null}
        {step.kind === 'code' ? (
          <CodeCells
            value={code}
            testId="signin-code-input"
            label="Sign-in code"
            bad={step.wrong && code.length === CODE_LENGTH}
            disabled={redeeming}
            onChange={typeCode}
          />
        ) : null}
        {step.kind === 'token' ? (
          <textarea
            className="pairing-input"
            data-testid="pairing-input"
            aria-label="Credential token"
            placeholder="eyJ…"
            rows={5}
            autoFocus
            value={jwt}
            onChange={(e) => tokenTyped(e.target.value)}
            onPaste={(e: ClipboardEvent<HTMLTextAreaElement>) =>
              tokenFinished(e.clipboardData.getData('text'))
            }
            onKeyDown={(e) => {
              if (!isSubmitChord(e)) return;
              e.preventDefault();
              tokenFinished(jwt);
            }}
          />
        ) : null}
      </div>
    </main>
  );
}
