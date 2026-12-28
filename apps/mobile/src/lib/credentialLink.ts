// The credential link: `patch://pair?credential=<credential>&server=<origin>`.
// It pairs this phone with a credential minted elsewhere (`mint-surface-jwt`),
// for test rigs. Only a test build takes one (src/lib/testLinks.ts); a release
// refuses it, and people pair by scanning a `patch-pair://` code (app/pair.tsx).
// No server address is built into the app, so a link that is to yield a usable
// phone names the server too.
//
// A link is checked with the server BEFORE anything on the phone changes. Its
// credential can already be dead — a link is single-use in effect, because
// pairing again from the same phone revokes the surface it named — and adopting
// it first threw away the pairing that was working and left the phone signed
// out. Now a refused link changes nothing and says so; only a link the server
// accepts replaces the pairing. While the check runs, a refusal of the
// credential the phone holds waits for its outcome (holdRefusalWhileCheckingLink).

import * as Linking from 'expo-linking';
import {
  errorCopy,
  serverOrigin,
  verdictOfClose,
  verdictOfFrame,
  type CredentialVerdict,
} from '@patch/wire';
import { getRoute, setRoute, wsUrlOf } from '../config';
import { pairCredential } from './accountData';
import { helloFrame } from './hello';
import { pointUpdatesAtServer } from './updateSource';
import { useUiStore } from '../stores/uiStore';

/** How long the server has to answer the check before the link is reported unchecked. */
export const LINK_CHECK_TIMEOUT_MS = 15_000;

/** What a credential link carries. */
export interface CredentialLink {
  credential: string;
  /** The origin of the server it names, when it names one. */
  server: string | null;
}

/**
 * The credential (and server) `url` carries, or null when it is not a `patch://pair` link.
 * Throws when the server it names is not a plain address.
 */
export function parseCredentialLink(url: string): CredentialLink | null {
  const { hostname, queryParams } = Linking.parse(url);
  if (hostname !== 'pair') return null;
  const params = queryParams ?? {};
  const credential = params['credential'];
  if (typeof credential !== 'string' || credential.length === 0) return null;
  const named = params['server'];
  if (typeof named !== 'string' || named.length === 0) return { credential, server: null };
  const server = serverOrigin(named);
  if (server === null)
    throw new Error('The pairing link names a server that is not a plain address');
  return { credential, server };
}

/**
 * Ask the server whether it takes `credential`: open a socket, say hello with
 * it, and read the answer (src/lib/hello.ts). Rejects when the server cannot be
 * reached or gives no answer.
 */
export function checkCredential(server: string, credential: string): Promise<CredentialVerdict> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrlOf(server));
    let settled = false;
    const finish = (verdict: CredentialVerdict | Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws.close();
      } catch {
        // already closed
      }
      if (verdict instanceof Error) reject(verdict);
      else resolve(verdict);
    };
    const timer = setTimeout(
      () => finish(new Error(`${server} did not answer`)),
      LINK_CHECK_TIMEOUT_MS,
    );
    ws.onopen = (): void => ws.send(JSON.stringify(helloFrame(credential)));
    ws.onmessage = (msg: { data: unknown }): void => {
      if (typeof msg.data !== 'string') return;
      let frame: { type?: unknown; reason?: unknown };
      try {
        frame = JSON.parse(msg.data) as typeof frame;
      } catch {
        return;
      }
      if (typeof frame.type !== 'string') return;
      const verdict = verdictOfFrame({
        type: frame.type,
        ...(typeof frame.reason === 'string' ? { reason: frame.reason } : {}),
      });
      if (verdict) finish(verdict);
    };
    ws.onclose = (ev?: { code?: number; reason?: string }): void => {
      finish(
        verdictOfClose(ev?.code, ev?.reason) ??
          new Error(`${server} closed the connection (${ev?.code ?? 'no code'})`),
      );
    };
    ws.onerror = (): void => {
      // 'close' follows.
    };
  });
}

/** Whether a link is being checked now. */
let checking = false;
/** What the live connection was told while a link was being checked, held for the outcome. */
let heldRefusal: (() => void) | null = null;

/**
 * The live connection's credential was refused while a link is being checked:
 * hold what the refusal would do until the check is over. The check itself is
 * the usual cause — the server retires the phone's old surface as soon as the
 * new credential says hello — so an adopted link drops it, and a link that is
 * not adopted lets it stand. False when no link is being checked.
 */
export function holdRefusalWhileCheckingLink(apply: () => void): boolean {
  if (!checking) return false;
  heldRefusal = apply;
  return true;
}

/** Say why a link was not taken. The pairing the phone had is still the one it uses. */
function sayRefused(reason: string): void {
  const detail = 'Make a new one on your computer.';
  // 'surface revoked' is the hub's word for a surface that was paired and then
  // replaced — the link was used.
  if (reason === 'surface revoked') {
    useUiStore.getState().pushError(errorCopy.title('pairingLinkUsed'), { detail });
    return;
  }
  useUiStore
    .getState()
    .pushError(errorCopy.title('pairingLinkRefused'), { detail: `${reason}. ${detail}` });
}

/**
 * Pair with the link at `url`, once the server has accepted its credential.
 * `adopted` runs only then, after the credential and route are saved, to start
 * the app on them. Resolves false when `url` is not a credential link.
 */
export async function openCredentialLink(url: string, adopted: () => void): Promise<boolean> {
  const link = parseCredentialLink(url);
  if (!link) return false;
  const route = getRoute();
  const server = link.server ?? (route?.kind === 'direct' ? route.url : null);
  if (server === null) {
    useUiStore
      .getState()
      .pushError(errorCopy.title('pairingLinkUnchecked'), { detail: 'The link names no server.' });
    return true;
  }
  let verdict: CredentialVerdict | Error;
  checking = true;
  try {
    verdict = await checkCredential(server, link.credential);
  } catch (e) {
    verdict = e as Error;
  } finally {
    checking = false;
  }
  const held = heldRefusal;
  heldRefusal = null;
  if (verdict instanceof Error || verdict.kind !== 'accepted') {
    if (verdict instanceof Error) {
      useUiStore
        .getState()
        .pushError(errorCopy.title('pairingLinkUnchecked'), { detail: verdict.message });
    } else if (verdict.kind === 'retry') {
      useUiStore
        .getState()
        .pushError(errorCopy.title('pairingLinkUnchecked'), { detail: 'Try the link again.' });
    } else if (verdict.kind === 'expired') {
      // A link carries no device key, so its credential cannot be renewed.
      useUiStore.getState().pushError(errorCopy.title('pairingLinkExpired'), {
        detail: 'Make a new one on your computer.',
      });
    } else {
      sayRefused(verdict.reason);
    }
    held?.();
    return true;
  }
  await pairCredential(link.credential);
  if (link.server !== null) setRoute({ kind: 'direct', url: link.server });
  pointUpdatesAtServer();
  adopted();
  return true;
}
