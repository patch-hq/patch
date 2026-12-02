// "On my server" (spec/05 § Desktop first run): the user gives the pairing code
// their server printed (`patch-server pair`) and this turns it into a credential
// for this app on that server, and the connection to remember — the server's own
// address, or a relay with the loopback port its bridge will listen on.

import { generateUserKeypair } from '@patch/auth';
import { lookupPairSlot, RelayClient, type WebSocketCtor } from '@patch/relay';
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

/**
 * "Add to my Patch" with the six characters another device showed (spec/10 §
 * Surface linking). The relay says which servers hold the first three; the last
 * three travel only inside the encrypted session to each of them, so the relay
 * never sees what proves possession. Servers other than the right one just say
 * the code is not theirs.
 */
export async function joinWithCode(
  typed: string,
  opts: JoinOptions & { relayUrl: string },
): Promise<Joined> {
  const code = parseShortCode(typed);
  const { servers, direct } = await lookupPairSlot(opts.relayUrl, code.slot).catch((e: unknown) => {
    throw unreachable('the relay', e);
  });
  if (servers.length === 0 && direct.length === 0) {
    throw new SetupFailure(
      'No Patch is showing that code. Check it, or make a new one on your other device.',
    );
  }
  const device = generateUserKeypair();
  const body = JSON.stringify({
    code: `${code.slot}${code.secret}`,
    devicePublicKey: device.publicKey,
    clientType: 'surface-desktop',
    deviceId: opts.deviceId,
    label: opts.label,
  });
  let refused: SetupFailure | null = null;
  // A wrong secret is worth saying; "not mine" from a server sharing the slot is not.
  const note = (status: number, answer: PairCompleteBody): void => {
    if (status === 400 || refused === null) refused = refusal(status, answer);
  };
  // A server with a public address takes the typed code straight over HTTPS: the
  // secret half goes to that server, never to the relay that named it.
  for (const { server } of direct) {
    let res: Response;
    try {
      res = await fetch(`${server}/api/auth/pair/code`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      });
    } catch (e) {
      refused ??= unreachable(server, e);
      continue;
    }
    const answer = (await res.json()) as PairCompleteBody;
    if (res.status === 200) {
      if (!answer.credential)
        throw new Error('The other Patch accepted the code but sent no credential');
      return { connection: { mode: 'remote', server }, credential: answer.credential };
    }
    note(res.status, answer);
  }
  for (const server of servers) {
    const relay = { url: opts.relayUrl.replace(/\/+$/, ''), ...server };
    const client = await RelayClient.connect(relay, {
      WebSocket: WebSocket as unknown as WebSocketCtor,
    }).catch((e: unknown) => {
      throw unreachable('the relay', e);
    });
    try {
      const res = await client.fetch('/api/auth/pair/code', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      });
      const answer = JSON.parse(new TextDecoder().decode(res.body)) as PairCompleteBody;
      if (res.status === 200) {
        if (!answer.credential)
          throw new Error('The other Patch accepted the code but sent no credential');
        return {
          connection: { mode: 'relay', relay, port: await (opts.bridgePort ?? freePort)() },
          credential: answer.credential,
        };
      }
      note(res.status, answer);
    } finally {
      client.close();
    }
  }
  throw refused ?? new SetupFailure('That code did not work. Make a new one on your other device.');
}
