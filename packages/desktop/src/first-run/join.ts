// "On my server" (spec/05 § Desktop first run): the user gives the pairing code
// their server printed (`patch-server pair`) and this turns it into a credential
// for this app on that server, and the connection to remember — the server's own
// address, or a relay with the loopback port its bridge will listen on.

import { generateUserKeypair } from '@patch/auth';
import { lookupPairSlot, RelayClient, type WebSocketCtor } from '@patch/relay';
import { parsePairingUri, parseShortCode } from '@patch/wire';
import WebSocket from 'ws';
import type { Connection } from './connection.js';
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

/**
 * What a refused pairing says. A body the server's schema rejects is almost
 * always the two ends being on different releases, so it says that, naming the
 * fields, instead of the server's bare "invalid body".
 */
export function refusalMessage(status: number, answer: PairCompleteBody): string {
  if (answer.error === 'invalid body') {
    const fields = (answer.issues ?? [])
      .map((i) => [i.path?.join('.'), i.message].filter(Boolean).join(': '))
      .filter((f) => f !== '');
    const detail = fields.length > 0 ? ` (${fields.join('; ')})` : '';
    return `This app and the other Patch are on different versions${detail}. Update both to the latest release, then connect again.`;
  }
  return answer.error ?? `The server refused the code (HTTP ${status})`;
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
    const client = await RelayClient.connect(code.relay, {
      WebSocket: WebSocket as unknown as WebSocketCtor,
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
      throw new Error(`Could not reach ${server}: ${(e as Error).message}`);
    }
  }

  if (status !== 200) throw new Error(refusalMessage(status, answer));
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
  const { servers, direct } = await lookupPairSlot(opts.relayUrl, code.slot);
  if (servers.length === 0 && direct.length === 0) {
    throw new Error(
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
  let refusal: string | null = null;
  // A wrong secret is worth saying; "not mine" from a server sharing the slot is not.
  const note = (status: number, answer: PairCompleteBody): void => {
    if (status === 400 || refusal === null) refusal = refusalMessage(status, answer);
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
      refusal ??= `Could not reach ${server}: ${(e as Error).message}`;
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
  throw new Error(refusal ?? 'That code did not work. Make a new one on your other device.');
}
