// The Worker's limit on connects from one address. The Node relay has none: it
// runs behind a proxy, whose address is the only one it sees.

import { expect, it } from 'vitest';
import WebSocket from 'ws';
import { channelFor, generateServerIdentity } from '../src/crypto.js';
import { external, startRelay } from './target.js';

it.skipIf(!external)(
  'refuses an address that keeps connecting as a server, each time on a new channel',
  async () => {
    const relay = await startRelay();
    const held: WebSocket[] = [];
    const connect = (): Promise<number> =>
      new Promise((resolve, reject) => {
        const channel = channelFor(generateServerIdentity().publicKey);
        const ws = new WebSocket(`${relay.url}/v1/connect?channel=${channel}&role=server`);
        held.push(ws);
        ws.on('open', () => resolve(101));
        ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
        ws.on('error', reject);
      });
    const answers: number[] = [];
    while (!answers.includes(429) && answers.length < 600)
      answers.push(...(await Promise.all(Array.from({ length: 30 }, connect))));
    expect(answers).toContain(429);
    // 120 a minute, and one new minute may begin while this runs.
    expect(answers.filter((a) => a === 101).length).toBeLessThanOrEqual(240);
    for (const ws of held) ws.on('error', () => undefined).terminate();
  },
  60_000,
);
