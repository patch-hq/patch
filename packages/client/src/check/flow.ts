// The device check as one flow (spec/10 § Device check): ask for the challenge, have the platform prove it, hand the proof
// back to be attached. A prompt is never retried here: a person presses again.

import {
  CHECK_HEADER,
  CHALLENGE_LIFE_MS,
  CHECK_PROTOCOL,
  type CheckChallenge,
  type CheckProof,
  type CheckState,
  type CheckedDecision,
} from '@patch/wire';
import type { Level } from '@patch/wire/access';
import { ApiError } from '../rest/request.js';
import { api } from '../rest/endpoints/index.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { deviceChecker, type DeviceChecker } from './checker.js';
import { useCheckStore } from './store.js';
import { JOIN_WHAT, JOIN_WORDS, type CheckStop } from './words.js';

/** A proof to attach, no proof because none is asked of this answer, or the reason there is none. */
export type Checked = { ok: true; proof?: CheckProof } | { ok: false; stop: CheckStop };

const stop = (s: CheckStop): Checked => ({ ok: false, stop: s });
const now = (): number => Date.now();

/** Whether the server is known to be below the check's protocol, which is sent a plain answer. False while the greeting has not come. */
export const serverLacksCheck = (): boolean => {
  const protocol = usePresenceStore.getState().serverProtocol;
  return protocol !== null && protocol < CHECK_PROTOCOL;
};

/** The server's protocol, waiting for the greeting that says it: an older server has no check routes to ask. */
function protocolKnown(): Promise<number> {
  const known = usePresenceStore.getState().serverProtocol;
  if (known !== null) return Promise.resolve(known);
  return new Promise((resolve) => {
    const stop = usePresenceStore.subscribe((s) => {
      if (s.serverProtocol === null) return;
      stop();
      resolve(s.serverProtocol);
    });
  });
}

export async function refreshCheckState(): Promise<CheckState> {
  const server = await api.checkState();
  useCheckStore.setState({ server, requests: server.requests });
  return server;
}

/** For a screen that lists who approves: nothing tells a device that another has set itself up. */
export async function loadCheckState(): Promise<void> {
  if ((await protocolKnown()) >= CHECK_PROTOCOL) await refreshCheckState();
}

/** The platform's checker if it can check now, else why not. */
async function ready(state: CheckState): Promise<DeviceChecker | CheckStop> {
  const checker = deviceChecker();
  if (!checker) return 'update';
  if (state.broken) return 'unreadable';
  const status = await checker.status();
  if (status === 'locked') return 'locked';
  if (status === 'unsupported') return 'cannot-check';
  if (status === 'no-lock') return 'no-lock';
  if (status === 'no-policy') return 'no-policy';
  if (status === 'invalidated') return 'invalidated';
  return checker;
}

/** Why this device may not answer yet, or null: once setup has happened, a device on the list has to allow it. */
function notAllowed(state: CheckState): 'unknown-device' | 'nobody-left' | null {
  if (!state.setUp || state.enrolled) return null;
  return state.devices.length === 0 ? 'nobody-left' : 'unknown-device';
}

async function prove(
  checker: DeviceChecker,
  challenge: CheckChallenge,
  what: string,
  setUp: boolean,
): Promise<Checked> {
  const arrived = now();
  const proof = await checker.prove(challenge, what, setUp);
  if (proof === 'cancelled') return stop('cancelled');
  if (now() - arrived >= CHALLENGE_LIFE_MS) return stop('expired');
  return { ok: true, proof };
}

/** The proof for a card's answer, asked for before the answer is sent. */
export async function proveAnswer(
  requestId: string,
  decision: CheckedDecision,
  what: string,
  level?: Level,
): Promise<Checked> {
  if ((await protocolKnown()) < CHECK_PROTOCOL) return { ok: true };
  const state = await refreshCheckState();
  if (!state.required) return { ok: true };
  const checker = await ready(state);
  if (typeof checker === 'string') return stop(checker);
  const waits = notAllowed(state);
  if (waits) return stop(waits);
  const challenge = await api
    .checkChallenge({ for: 'answer', requestId, decision, ...(level ? { level } : {}) })
    .catch((e: unknown) => {
      if (e instanceof ApiError && e.code === 'not_found') return 'ended' as const;
      throw e;
    });
  if (challenge === 'ended') return stop('ended');
  if (!challenge.required) return { ok: true };
  return prove(checker, challenge, what, !state.enrolled);
}

/** The proof for a REST call the server refused `check_required`, for the call to be sent again with it. */
export async function proveRoute(challenge: CheckChallenge, what: string): Promise<Checked> {
  const state = await refreshCheckState();
  const checker = await ready(state);
  if (typeof checker === 'string') return stop(checker);
  const waits = notAllowed(state);
  if (waits) return stop(waits);
  return prove(checker, challenge, what, !state.enrolled);
}

/** The proof as the header carries it: JSON, base64url. */
export function proofHeader(proof: CheckProof): Record<string, string> {
  const bytes = new TextEncoder().encode(JSON.stringify(proof));
  const b64 = btoa(String.fromCharCode(...bytes));
  return { [CHECK_HEADER]: b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') };
}

/** This device is not allowed to approve: ask the devices that are. It then waits for `check.device_resolved`. */
export async function askToBeAllowed(): Promise<CheckStop | 'asked'> {
  const { join } = useCheckStore.getState();
  if (join) return 'asked';
  useCheckStore.setState({ join: { phase: 'checking' }, notice: null });
  try {
    const state = await refreshCheckState();
    const checker = await ready(state);
    if (typeof checker === 'string') return checker;
    if (notAllowed(state) === 'nobody-left') return 'nobody-left';
    const challenge = await api.checkChallenge({ for: 'join' });
    if (!challenge.required) throw new Error('The server asked for no check of a device joining');
    const proved = await prove(checker, challenge, JOIN_WHAT, true);
    if (!proved.ok) return proved.stop;
    const asked = await api.checkAsk({ proof: proved.proof! });
    useCheckStore.setState({
      join: { phase: 'waiting', id: asked.id },
    });
    return 'asked';
  } finally {
    if (useCheckStore.getState().join?.phase === 'checking') useCheckStore.setState({ join: null });
  }
}

/** Withdraw this device's ask: it denies its own request, so the other devices' dialogs close too. A request already gone is withdrawn. */
export async function withdrawAsk(): Promise<void> {
  const { join } = useCheckStore.getState();
  if (join?.phase !== 'waiting') return;
  useCheckStore.setState({ join: null });
  try {
    await api.checkDeny(join.id);
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 404)) throw e;
  }
}

export const allowDevice = (id: string) => api.checkAllow(id);
export const denyDevice = (id: string) => api.checkDeny(id);

/** `check.device_requested`: another device asks. */
export function deviceRequested(r: {
  id: string;
  label: string;
  kind: CheckState['requests'][number]['kind'];
  expiresAt: number;
}): void {
  useCheckStore.setState((s) => ({ requests: [...s.requests.filter((x) => x.id !== r.id), r] }));
}

/** `check.device_resolved`: the prompt goes, and this device's own ask is answered. */
export function deviceResolved(id: string, outcome: keyof typeof JOIN_WORDS): void {
  const { join } = useCheckStore.getState();
  const mine = join?.phase === 'waiting' && join.id === id;
  useCheckStore.setState((s) => ({
    requests: s.requests.filter((r) => r.id !== id),
    ...(mine
      ? {
          join: null,
          notice: JOIN_WORDS[outcome],
          answering: Object.fromEntries(
            Object.entries(s.answering).filter(([, a]) => a !== 'unknown-device'),
          ),
        }
      : {}),
  }));
  if (mine) void refreshCheckState();
}
