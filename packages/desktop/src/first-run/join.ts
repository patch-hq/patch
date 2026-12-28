// "On my server" (spec/05 § Desktop first run): the user gives the pairing code
// their server printed (`patch-server pair`) and this turns it into a credential
// for this app on that server, and the connection to remember — the server's own
// address, or a relay with the loopback port its bridge will listen on.

import { generateUserKeypair } from '@patch/auth';
import {
  beginTypedCode,
  openTypedCode,
  proveTypedCode,
  sealTypedCode,
  type TypedCodeServer,
} from '@patch/auth/typed-code';
import { isLoopbackOrigin, lookupPairSlot, RelayClient, type WebSocketCtor } from '@patch/relay';
import { parsePairingUri, parseShortCode } from '@patch/wire';
import WebSocket from 'ws';
import type { Connection } from './connection.js';
import { SetupFailure } from './failure.js';
import { freePort } from './local-server.js';

export interface JoinOptions {
  /** What the server shows for this app in its list of devices. */
  label: string;
  /** This computer's fixed identity, so joining again updates its entry instead of adding one. */
  deviceId: string;
  /** A loopback port for a relayed server's bridge; chosen once and kept for good. */
  bridgePort?: () => Promise<number>;
}

export interface Joined {
  connection: Connection;
  credential: string;
}

interface PairCompleteBody {
  credential?: string;
  error?: string;
  issues?: { path?: (string | number)[]; message?: string }[];
}

/** The fields a server's schema rejected, as `field: reason` text, or undefined when it named none. */
export function refusedFields(answer: PairCompleteBody): string | undefined {
  const fields = (answer.issues ?? [])
    .map((i) => [i.path?.join('.'), i.message].filter(Boolean).join(': '))
    .filter((f) => f !== '');
  return fields.length > 0 ? fields.join('; ') : undefined;
}

/**
 * What a refused pairing says, in words. A body the server's schema rejects is a
 * bug in one of the two ends (older releases are served, never refused), so it
 * says it could not join and to update Patch here; the fields go in the detail.
 */
export function refusalMessage(status: number, answer: PairCompleteBody): string {
  if (answer.error === 'invalid body') {
    return 'Couldn’t join. Update Patch on this computer, then try again.';
  }
  if (
    answer.error === 'unknown code' ||
    answer.error === 'code already used' ||
    answer.error === 'code expired'
  ) {
    return 'That code has expired or been used. Make a new one on your other device.';
  }
  return answer.error ?? `The server refused the code (HTTP ${status})`;
}

/** A refusal as a failure: the sentence, and the schema fields (when it was one) behind Details. */
export function refusal(status: number, answer: PairCompleteBody): SetupFailure {
  return new SetupFailure(
    refusalMessage(status, answer),
    answer.error === 'invalid body' ? refusedFields(answer) : undefined,
  );
}

/** What is said when a server or the relay cannot be reached: where, and what to do. */
function unreachable(where: string, e: unknown): SetupFailure {
  const raw = e instanceof Error ? e.message : String(e);
  return new SetupFailure(
    where === 'the relay'
      ? 'Couldn’t reach your other Patch through the relay. Check this computer’s internet connection and that Patch is running on the other device, then try again.'
      : `Couldn’t reach ${where}. Check the address, and that this computer can get to it.`,
    raw,
    { cause: e },
  );
}

export async function joinServer(input: string, opts: JoinOptions): Promise<Joined> {
  const code = parsePairingUri(input);
  const body = {
    nonce: code.nonce,
    devicePublicKey: generateUserKeypair().publicKey,
    clientType: 'surface-desktop',
    deviceId: opts.deviceId,
    label: opts.label,
  };

  let status: number;
  let answer: PairCompleteBody;
  if (code.relay) {
    const relay = code.relay;
    const client = await RelayClient.connect(relay, {
      WebSocket: WebSocket as unknown as WebSocketCtor,
    }).catch((e: unknown) => {
      throw unreachable('the relay', e);
    });
    try {
      const res = await client.fetch('/api/auth/pair/complete', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      status = res.status;
      answer = JSON.parse(new TextDecoder().decode(res.body)) as PairCompleteBody;
    } finally {
      client.close();
    }
  } else {
    const server = code.server as string;
    try {
      const res = await fetch(`${server}/api/auth/pair/complete`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      status = res.status;
      answer = (await res.json()) as PairCompleteBody;
    } catch (e) {
      throw unreachable(server, e);
    }
  }

  if (status !== 200) throw refusal(status, answer);
  if (!answer.credential) throw new Error('The server accepted the code but sent no credential');
  const connection: Connection = code.relay
    ? { mode: 'relay', relay: code.relay, port: await (opts.bridgePort ?? freePort)() }
    : { mode: 'remote', server: code.server as string };
  return { connection, credential: answer.credential };
}

/** Servers one typed code is tried against, at most: what the relay lists under a slot is not ours. */
export const MAX_CANDIDATES = 8;

const CODE_GONE = 'That code has expired or been used. Make a new one on your other device.';

/** A way to send requests to one server the directory named. */
interface Channel {
  post(path: string, body: unknown): Promise<{ status: number; answer: unknown }>;
  close(): void;
}

/** A server that may be the one showing the code. */
interface Candidate {
  /** What the exchange is bound to: what this computer connects to, not what anyone claims. */
  identity: TypedCodeServer;
  open(): Promise<Channel>;
  connection(): Promise<Connection>;
}

function directCandidate(server: string): Candidate {
  return {
    identity: { server },
    open: async () => ({
      post: async (path, body) => {
        try {
          const res = await fetch(`${server}${path}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          });
          return { status: res.status, answer: (await res.json()) as unknown };
        } catch (e) {
          throw unreachable(server, e);
        }
      },
      close: () => {},
    }),
    connection: async () => ({ mode: 'remote', server }),
  };
}

function relayCandidate(
  relay: { url: string; channel: string; serverKey: string },
  bridgePort: () => Promise<number>,
): Candidate {
  return {
    identity: { serverKey: relay.serverKey },
    open: async () => {
      const client = await RelayClient.connect(relay, {
        WebSocket: WebSocket as unknown as WebSocketCtor,
      }).catch((e: unknown) => {
        throw unreachable('the relay', e);
      });
      return {
        post: async (path, body) => {
          const res = await client.fetch(path, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          });
          return {
            status: res.status,
            answer: JSON.parse(new TextDecoder().decode(res.body)) as unknown,
          };
        },
        close: () => client.close(),
      };
    },
    connection: async () => ({ mode: 'relay', relay, port: await bridgePort() }),
  };
}

/** Why no server took the code, the most useful reason first. */
interface Misses {
  wrong?: boolean;
  gone?: boolean;
  old?: boolean;
  other?: SetupFailure;
}

function missed({ wrong, gone, old, other }: Misses): SetupFailure {
  if (wrong) return new SetupFailure('That code is not right. Check it and try again.');
  if (gone) return new SetupFailure(CODE_GONE);
  if (old) {
    return new SetupFailure('Update Patch on your other device, then make a new code.');
  }
  return other ?? new SetupFailure('That code did not work. Make a new one on your other device.');
}

/**
 * "Add to my Patch" with the code another device showed (spec/10 § Short pairing
 * code). The relay says which servers hold its first three characters. With each
 * in turn this runs a key exchange that proves both ends have the whole code
 * without either sending it; a server that cannot show it has the code is sent
 * nothing more. The device's key and the credential that answers it travel
 * sealed with the exchange's session key. Anyone can claim a slot, so an address
 * on this computer is tried only by a dev build.
 */
export async function joinWithCode(
  typed: string,
  opts: JoinOptions & { relayUrl: string; devBuild: boolean },
): Promise<Joined> {
  const parsed = parseShortCode(typed);
  const code = `${parsed.slot}${parsed.secret}`;
  const { servers, direct } = await lookupPairSlot(opts.relayUrl, parsed.slot).catch(
    (e: unknown) => {
      throw unreachable('the relay', e);
    },
  );
  const relayUrl = opts.relayUrl.replace(/\/+$/, '');
  const listed = [...new Set(direct.map((d) => d.server))];
  const own = opts.devBuild ? [] : listed.filter(isLoopbackOrigin);
  const candidates = [
    ...listed.filter((server) => !own.includes(server)).map(directCandidate),
    ...servers.map((s) => relayCandidate({ url: relayUrl, ...s }, opts.bridgePort ?? freePort)),
  ].slice(0, MAX_CANDIDATES);
  if (candidates.length === 0) {
    throw new SetupFailure(
      'No Patch is showing that code. Check it, or make a new one on your other device.',
      own.length > 0
        ? `The relay listed only addresses on this computer, which are not tried: ${own.join(', ')}`
        : undefined,
    );
  }
  const device = {
    devicePublicKey: generateUserKeypair().publicKey,
    clientType: 'surface-desktop',
    deviceId: opts.deviceId,
    label: opts.label,
  };
  const misses: Misses = {};
  for (const candidate of candidates) {
    const joined = await tryCandidate(candidate, { slot: parsed.slot, code, device }, misses);
    if (joined) return joined;
  }
  throw missed(misses);
}

/**
 * One server. Null when it is not the one showing the code, with why in `misses`.
 * Once it has proved it is, anything that goes wrong is thrown: no other server
 * can be the right one.
 */
async function tryCandidate(
  candidate: Candidate,
  { slot, code, device }: { slot: string; code: string; device: unknown },
  misses: Misses,
): Promise<Joined | null> {
  let channel: Channel | undefined;
  try {
    let proved: { proof: string; sessionKey: string };
    let attempt: string;
    try {
      channel = await candidate.open();
      const begun = await beginTypedCode(code);
      const res = await channel.post('/api/auth/pair/code/start', {
        slot,
        request: begun.request,
      });
      if (res.status === 404) misses.old = true;
      else if (res.status === 410) misses.gone = true;
      else if (res.status !== 200) {
        misses.other ??= refusal(res.status, res.answer as PairCompleteBody);
      }
      if (res.status !== 200) return null;
      const answer = res.answer as { attempt: string; response: string };
      const done = await proveTypedCode(
        begun.state,
        code,
        { slot, server: candidate.identity },
        answer.response,
      );
      if (!done) {
        misses.wrong = true;
        return null;
      }
      proved = done;
      attempt = answer.attempt;
    } catch (e) {
      // A server that is not there or talks nonsense may not be ours: try the next.
      misses.other ??=
        e instanceof SetupFailure
          ? e
          : new SetupFailure(
              'That code did not work. Make a new one on your other device.',
              e instanceof Error ? e.message : String(e),
              { cause: e },
            );
      return null;
    }
    const res = await channel.post('/api/auth/pair/code/finish', {
      attempt,
      proof: proved.proof,
      sealed: sealTypedCode(proved.sessionKey, 'device', device),
    });
    if (res.status !== 200) throw refusal(res.status, res.answer as PairCompleteBody);
    let opened: PairCompleteBody;
    try {
      opened = openTypedCode(
        proved.sessionKey,
        'server',
        (res.answer as { sealed: string }).sealed,
      ) as PairCompleteBody;
    } catch (e) {
      throw new SetupFailure(
        'Couldn’t join: the answer was altered on the way. Make a new code and try again.',
        e instanceof Error ? e.message : String(e),
        { cause: e },
      );
    }
    if (!opened.credential)
      throw new Error('The other Patch accepted the code but sent no credential');
    return { connection: await candidate.connection(), credential: opened.credential };
  } finally {
    channel?.close();
  }
}
